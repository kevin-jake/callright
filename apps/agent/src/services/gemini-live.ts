import {
  GoogleGenAI,
  Modality,
  type Blob,
  type FunctionCall,
  type FunctionResponse,
  type LiveServerMessage,
} from '@google/genai';
import { config } from '../config';
import type { CallActionRecord, CallSession, TranscriptLine } from '../types';
import { ToolService } from './tools';
import { decodeTwilioMulaw, encodeTwilioMulaw, parseSampleRate, resamplePcm16 } from './audio';
import { buildAgentSystemPrompt, getEnabledFunctionDeclarations, getRuntimeSnapshot } from './runtime-config';
import { CallRecorder } from './recording';

interface GeminiLiveBridgeOptions {
  session: CallSession;
  toolService: ToolService;
  sendAudioToCaller: (mulawBase64: string) => void;
  clearCallerAudio: () => void;
  onTranscript: (line: TranscriptLine) => void;
  onAction: (action: CallActionRecord) => void;
}

export class GeminiLiveBridge {
  private readonly ai: GoogleGenAI;
  private readonly callSession: CallSession;
  private readonly toolService: ToolService;
  private readonly sendAudioToCaller: (mulawBase64: string) => void;
  private readonly clearCallerAudio: () => void;
  private readonly onTranscript: (line: TranscriptLine) => void;
  private readonly onAction: (action: CallActionRecord) => void;
  private liveSession: any = null;
  /** Public: the silence watchdog in index.ts reads this. Set from the transcription deltas
   * rather than the recorded lines, because a line is only recorded once the agent replies and a
   * caller talking without pause would otherwise look silent. Either party's speech counts: the
   * agent spelling a name back is 20 s in which the caller is silent by definition, and counting
   * that as dead air hung up on a live conversation. */
  lastSpeechAt: number | null = null;
  private humanTranscriptBuffer = '';
  private agentTranscriptBuffer = '';
  private lastAudioMimeType = `audio/pcm;rate=${config.gemini.outputSampleRate}`;
  private readonly recorder: CallRecorder | null;

  constructor(options: GeminiLiveBridgeOptions) {
    this.ai = new GoogleGenAI({ apiKey: config.gemini.apiKey });
    this.callSession = options.session;
    this.toolService = options.toolService;
    this.sendAudioToCaller = options.sendAudioToCaller;
    this.clearCallerAudio = options.clearCallerAudio;
    this.onTranscript = options.onTranscript;
    this.onAction = options.onAction;
    this.recorder = CallRecorder.start(options.session.id);
  }

  async connect(): Promise<void> {
    if (!config.gemini.apiKey) {
      throw new Error('GEMINI_API_KEY is required for live voice mode');
    }

    const [systemPrompt, functionDeclarations] = await Promise.all([
      buildAgentSystemPrompt(this.callSession.orgId),
      getEnabledFunctionDeclarations(this.callSession.orgId),
    ]);

    this.liveSession = await this.ai.live.connect({
      model: config.gemini.liveModel,
      config: {
        responseModalities: [Modality.AUDIO],
        systemInstruction: [{ text: systemPrompt }],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        speechConfig: {
          ...(config.gemini.sessionLanguage ? { languageCode: config.gemini.sessionLanguage } : {}),
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: config.gemini.voiceName,
            },
          },
        },
        tools: [{ functionDeclarations }],
      },
      callbacks: {
        onopen: () => {
          this.recordAction('gemini_live_connected', `Connected to ${config.gemini.liveModel}`);
        },
        onmessage: async (message: LiveServerMessage) => {
          await this.handleServerMessage(message);
        },
        onerror: (error) => {
          this.recordAction('gemini_live_error', error.message || 'Unknown Gemini Live error');
        },
        onclose: () => {
          this.recordAction('gemini_live_closed', 'Gemini Live session closed');
        },
      },
    });
  }

  sendMulawAudio(base64Payload: string): void {
    if (!this.liveSession) {
      return;
    }

    const pcm8k = decodeTwilioMulaw(base64Payload);
    this.recorder?.addCallerPcm(pcm8k);
    const pcm16k = resamplePcm16(pcm8k, 8000, config.gemini.inputSampleRate);
    const audioBlob: Blob = {
      data: pcm16k.toString('base64'),
      mimeType: `audio/pcm;rate=${config.gemini.inputSampleRate}`,
    };

    this.liveSession.sendRealtimeInput({ audio: audioBlob });
  }

  sendTwilioAudio(base64Payload: string): void {
    this.sendMulawAudio(base64Payload);
  }

  sendTextInstruction(text: string): void {
    this.liveSession?.sendRealtimeInput({ text });
  }

  endInputAudio(): void {
    this.liveSession?.sendRealtimeInput({ audioStreamEnd: true });
  }

  close(): void {
    // Flush any remaining buffered transcript before closing
    if (this.humanTranscriptBuffer.trim()) {
      this.recordTranscript('human', this.humanTranscriptBuffer);
      this.humanTranscriptBuffer = '';
    }
    if (this.agentTranscriptBuffer.trim()) {
      this.recordTranscript('agent', this.agentTranscriptBuffer);
      this.agentTranscriptBuffer = '';
    }
    const recordingPath = this.recorder?.finish();
    if (recordingPath) {
      this.recordAction('call_recorded', `Recording saved to ${recordingPath}`);
    }
    this.liveSession?.close();
    this.liveSession = null;
  }

  private async handleServerMessage(message: LiveServerMessage): Promise<void> {
    const serverContent = message.serverContent;

    if (serverContent?.interrupted) {
      this.recordAction('gemini_interrupted', 'Model generation interrupted by caller activity');
      this.clearCallerAudio();
    }

    // Transcription arrives as deltas, so chunks are appended, not assigned: assigning kept only
    // the last fragment of each turn ("Va beh." for a 145 s call). Appended untrimmed or word
    // boundaries vanish -- recordTranscript() trims the finished line.
    const inputText = serverContent?.inputTranscription?.text;
    if (inputText) {
      this.humanTranscriptBuffer += inputText;
      this.lastSpeechAt = Date.now();
    }
    // Flushed outside the chunk check: the message that reports the turn over often carries no
    // text of its own, and nesting the flush dropped whatever was still buffered.
    // `finished` never arrives on the caller's side with this model, so the agent's turn ending is
    // the boundary: the model only replies once the caller has stopped. Without it the whole call
    // became one human line, flushed by close(). Flushed before the agent's turn below so the two
    // land in the order they were spoken.
    if (serverContent?.inputTranscription?.finished || serverContent?.turnComplete) {
      this.recordTranscript('human', this.humanTranscriptBuffer);
      this.humanTranscriptBuffer = '';
    }

    // message.text would do, but reading it makes the SDK log "there are non-text parts
    // inlineData..." once per audio turn (~40 lines a call); the parts carry the same text.
    const partsText = serverContent?.modelTurn?.parts?.map((part) => part.text ?? '').join('');
    const outputText = serverContent?.outputTranscription?.text || partsText;
    if (outputText) {
      this.agentTranscriptBuffer += outputText;
      this.lastSpeechAt = Date.now();
    }
    if (serverContent?.outputTranscription?.finished || serverContent?.turnComplete) {
      this.recordTranscript('agent', this.agentTranscriptBuffer);
      this.agentTranscriptBuffer = '';
    }

    const inlineAudio = message.data;
    if (inlineAudio) {
      const mimeType = serverContent?.modelTurn?.parts?.find((part) => 'inlineData' in part && part.inlineData)?.inlineData?.mimeType;
      this.lastAudioMimeType = mimeType || this.lastAudioMimeType;
      const pcm = Buffer.from(inlineAudio, 'base64');
      const geminiRate = parseSampleRate(this.lastAudioMimeType, config.gemini.outputSampleRate);
      const pcm8k = resamplePcm16(pcm, geminiRate, 8000);
      this.recorder?.addAgentPcm(pcm8k);
      this.sendAudioToCaller(encodeTwilioMulaw(pcm8k));
    }

    if (message.toolCall?.functionCalls?.length) {
      const functionResponses = await Promise.all(
        message.toolCall.functionCalls.map((call) => this.executeToolCall(call)),
      );
      this.liveSession?.sendToolResponse({ functionResponses });
    }
  }

  private async executeToolCall(functionCall: FunctionCall): Promise<FunctionResponse> {
    const name = functionCall.name || 'unknown_tool';
    const args = functionCall.args || {};

    this.recordAction('tool_requested', `${name}(${JSON.stringify(args)})`);

    try {
      let result;
      switch (name) {
        case 'lookup_contact':
          result = await this.toolService.lookupContact(String(args.phone || this.callSession.phone));
          break;
        case 'search_people_memory':
          result = await this.toolService.searchPeopleMemory(
            String(args.query || this.callSession.contactName || this.callSession.phone),
            args.phone ? String(args.phone) : this.callSession.phone,
            typeof args.limit === 'number' ? args.limit : undefined,
          );
          break;
        case 'get_recent_call_history':
          result = await this.toolService.getRecentCallHistory({
            phone: args.phone ? String(args.phone) : this.callSession.phone,
            customerName: args.customerName ? String(args.customerName) : this.callSession.contactName,
            limit: typeof args.limit === 'number' ? args.limit : undefined,
          });
          break;
        case 'lookup_service_directory':
          result = await this.toolService.lookupServiceDirectory(
            String(args.query || args.reason || 'front desk'),
          );
          break;
        case 'collect_callback_request':
          result = await this.toolService.collectCallbackRequest({
            customerName: args.customerName ? String(args.customerName) : this.callSession.contactName,
            phone: args.phone ? String(args.phone) : this.callSession.phone,
            topic: String(args.topic || 'General callback request'),
            preferredDate: args.preferredDate ? String(args.preferredDate) : undefined,
            preferredTime: args.preferredTime ? String(args.preferredTime) : undefined,
            note: args.note ? String(args.note) : undefined,
          });
          break;
        case 'log_call_screening': {
          result = await this.toolService.logCallScreening({
            who: String(args.who || this.callSession.contactName || 'Unknown caller'),
            forPerson: args.forPerson ? String(args.forPerson) : undefined,
            what: String(args.what || 'Not stated'),
            when: args.when ? String(args.when) : undefined,
            phone: String(args.phone || this.callSession.phone || ''),
            callerType: args.callerType ? String(args.callerType) : undefined,
            note: args.note ? String(args.note) : undefined,
          });
          // Stored as the outcome, not the summary: deriveSummary() rewrites summary on every
          // later transcript line and would drop it.
          const screeningSummary = (result.data as { summary?: string } | undefined)?.summary;
          if (screeningSummary) {
            this.callSession.outcome = screeningSummary;
          }
          break;
        }
        case 'book_appointment':
          result = await this.toolService.bookAppointment({
            customerName: String(args.customerName || this.callSession.contactName || 'Unknown Customer'),
            phone: String(args.phone || this.callSession.phone),
            service: String(args.service || 'General Service'),
            staffMember: args.staffMember ? String(args.staffMember) : undefined,
            date: String(args.date || 'today'),
            time: String(args.time || '10:00'),
            reason: String(args.reason || 'General consultation'),
            language: args.language ? String(args.language) : undefined,
            callId: this.callSession.id,
          });
          break;
        case 'reschedule_appointment':
          result = await this.toolService.rescheduleAppointment({
            phone: String(args.phone || this.callSession.phone),
            customerName: args.customerName ? String(args.customerName) : this.callSession.contactName,
            currentDate: args.currentDate ? String(args.currentDate) : undefined,
            newDate: String(args.newDate || 'tomorrow'),
            newTime: String(args.newTime || '10:00'),
            service: args.service ? String(args.service) : undefined,
            reason: args.reason ? String(args.reason) : undefined,
          });
          break;
        case 'cancel_appointment':
          result = await this.toolService.cancelAppointment({
            phone: String(args.phone || this.callSession.phone),
            customerName: args.customerName ? String(args.customerName) : this.callSession.contactName,
            date: args.date ? String(args.date) : undefined,
            reason: args.reason ? String(args.reason) : undefined,
          });
          break;
        case 'schedule_follow_up':
          result = await this.toolService.scheduleFollowUp(
            String(args.phone || this.callSession.phone),
            String(args.date || 'tomorrow'),
            String(args.note || 'Follow-up requested during live call'),
          );
          break;
        case 'log_marketing_interest':
          result = await this.toolService.logMarketingInterest({
            phone: String(args.phone || this.callSession.phone),
            customerName: args.customerName ? String(args.customerName) : this.callSession.contactName,
            campaign: String(args.campaign || 'business outreach'),
            interestLevel: args.interestLevel ? String(args.interestLevel) : undefined,
            note: args.note ? String(args.note) : undefined,
            doNotCall: Boolean(args.doNotCall),
          });
          break;
        case 'search_business_knowledge':
          result = await this.toolService.searchKnowledge(String(args.query || 'business information'));
          break;
        case 'search_external_knowledge':
          result = await this.toolService.searchExternalKnowledge(
            String(args.query || 'public business information'),
          );
          break;
        case 'send_sms':
          result = await this.toolService.sendSMS(
            String(args.to || this.callSession.phone),
            String(args.message || ''),
          );
          break;
        case 'transfer_to_frontdesk': {
          const runtime = await getRuntimeSnapshot(this.callSession.orgId).catch(() => null);
          result = await this.toolService.transferCall(
            this.callSession.id,
            String(args.target || runtime?.config.receptionNumber || config.business.receptionNumber),
          );
          break;
        }
        default:
          result = {
            success: false,
            message: `Unsupported tool call: ${name}`,
          };
      }

      this.recordAction('tool_completed', `${name}: ${result.message}`);
      return {
        id: functionCall.id,
        name,
        response: { output: result },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown tool error';
      this.recordAction('tool_failed', `${name}: ${message}`);
      return {
        id: functionCall.id,
        name,
        response: {
          error: {
            message,
          },
        },
      };
    }
  }

  private recordTranscript(speaker: 'agent' | 'human', text: string): void {
    const clean = text.trim();
    if (!clean) {
      return;
    }

    this.onTranscript({
      speaker,
      text: clean,
      timestamp: new Date().toISOString(),
    });
  }

  private recordAction(type: string, description: string): void {
    this.onAction({
      type,
      description,
      timestamp: new Date().toISOString(),
    });
  }
}
