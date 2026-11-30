import { config } from '../../../config';
import { defaultCallControl } from '../../phone/call-control';
import type {
  TelephonyCallContext,
  TelephonyCallInfo,
  TelephonyInboundResponse,
  TelephonyOutboundCallResult,
  TelephonyProviderAdapter,
  TelephonyProviderStatus,
  TelephonyWebhookResult,
} from '../types';

// Calls arrive on a USB-attached phone polled by PhoneLineRuntime; there are no webhooks.
export class PhoneTelephonyAdapter implements TelephonyProviderAdapter {
  getProvider(): 'phone' {
    return 'phone';
  }

  getStatus(): TelephonyProviderStatus {
    return {
      provider: 'phone',
      label: `Phone (${config.phone.callControl})`,
      configured: true,
      ready: true,
      health: 'ready',
      controlMode: 'adb',
      liveMediaReady: true,
      entryPoint: null,
      message: 'Inbound calls are answered on the paired phone. Live link status is shown at runtime via /health.',
      webhookPath: '',
      statusPath: '',
      streamWebSocketPath: '',
      webhookUrl: '',
      statusCallbackUrl: '',
      mediaStreamUrl: '',
      details: [
        { label: 'call control', value: config.phone.callControl },
        { label: 'adb', value: config.phone.adbPath },
        { label: 'adb serial', value: config.phone.adbSerial || 'only device' },
        { label: 'audio source', value: config.phone.audioSource || 'auto (bluez_input.*)' },
        { label: 'audio sink', value: config.phone.audioSink || 'auto (bluez_output.*)' },
      ],
      notes: ['Inbound only, one call at a time.'],
    };
  }

  getWebhookUrl(): string {
    return '';
  }

  getStatusCallbackUrl(): string {
    return '';
  }

  getMediaStreamUrl(): string {
    return '';
  }

  getStatusPath(): string {
    return '';
  }

  getAnswerPath(): string {
    return '';
  }

  getStreamWebSocketPath(): string {
    return '';
  }

  verifyWebhookSignature(): boolean {
    return false;
  }

  extractCallContext(): TelephonyCallContext {
    return { providerCallId: '', direction: 'inbound', phone: 'unknown' };
  }

  async makeCall(): Promise<TelephonyOutboundCallResult> {
    throw new Error('The phone line is inbound only.');
  }

  async getCallInfo(): Promise<TelephonyCallInfo | null> {
    return null;
  }

  async handleWebhook(): Promise<TelephonyWebhookResult> {
    return { type: 'ignored' };
  }

  async hangupCall(): Promise<void> {
    await defaultCallControl.hangup();
  }

  async transferCall(): Promise<void> {
    throw new Error('The phone line cannot transfer calls.');
  }

  buildInboundResponse(): TelephonyInboundResponse {
    return {
      statusCode: 405,
      contentType: 'application/json',
      body: JSON.stringify({ ok: false, provider: 'phone', message: 'The phone line has no inbound webhook.' }),
    };
  }

  buildStreamMediaMessage(): string {
    throw new Error('The phone line does not use websocket media.');
  }

  buildClearAudioMessage(): string {
    throw new Error('The phone line does not use websocket media.');
  }
}
