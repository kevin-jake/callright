import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { config } from '../../config';
import { decodeTwilioMulaw, encodeTwilioMulaw } from '../audio';

// One phone on USB: adb drives the call, a USB sound card on the 3.5 mm jack carries the audio.
// See specs/phase-1-free-gates.md for the commands this relies on.

export interface PhoneAudioTransport {
  clearAudio: () => void;
  sendMulawAudio: (mulawBase64: string) => void;
}

interface CallPreflightPayload {
  direction: 'inbound' | 'outbound';
  orgId?: string;
  phone: string;
  providerCallId: string;
  routeKey?: string;
}

export interface PhoneRuntimeHandlers {
  onAudioFrame: (payload: { mulawBase64: string; providerCallId: string }) => void;
  onCallEnded: (payload: { providerCallId: string; reason: string }) => Promise<void>;
  onCallPreflight: (payload: CallPreflightPayload) => Promise<{ orgId: string; releaseReservation?: () => void }>;
  onCallReady: (payload: CallPreflightPayload & { orgId: string; transport: PhoneAudioTransport }) => Promise<void>;
}

export type PhoneCallState = 0 | 1 | 2; // TelephonyManager: idle, ringing, off-hook

export interface PhoneDeps {
  adbShell: (args: string[]) => Promise<string>;
  spawnAudio: (command: 'arecord' | 'aplay') => ChildProcess;
}

const POLL_MS = 500;
const SAMPLE_RATE = 8000;
const FRAME_BYTES = (SAMPLE_RATE / 50) * 2; // 20 ms of 16-bit mono
// shortcut: audio hops through 8 kHz mulaw so the Gemini bridge is reused unchanged; feed 16 kHz PCM straight in if recognition needs it.

/**
 * Reads `dumpsys telephony.registry`. Dual-SIM phones print one block per slot,
 * so the busiest slot wins. The number is only present while ringing.
 */
export function parseTelephonyRegistry(output: string): { state: PhoneCallState; number: string } {
  const states = [...output.matchAll(/mCallState=(\d)/g)].map((match) => Number(match[1]));
  const numbers = [...output.matchAll(/mCallIncomingNumber=(\S*)/g)].map((match) => match[1]);
  let best = 0;
  for (let i = 1; i < states.length; i += 1) {
    if (states[i] > states[best]) {
      best = i;
    }
  }
  const state = states[best];
  return {
    state: state === 1 || state === 2 ? state : 0,
    number: numbers[best] || '',
  };
}

export function adbShell(args: string[]): Promise<string> {
  const serial = config.phone.adbSerial ? ['-s', config.phone.adbSerial] : [];
  return new Promise((resolve, reject) => {
    execFile(config.phone.adbPath, [...serial, 'shell', ...args], { timeout: 10000 }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(stdout.replaceAll('\r', ''));
    });
  });
}

function spawnAudio(command: 'arecord' | 'aplay'): ChildProcess {
  return spawn(command, ['-q', '-D', config.phone.alsaDevice, '-t', 'raw', '-f', 'S16_LE', '-r', String(SAMPLE_RATE), '-c', '1'], {
    stdio: command === 'arecord' ? ['ignore', 'pipe', 'inherit'] : ['pipe', 'ignore', 'inherit'],
  });
}

interface ActiveCall {
  id: string;
  answered: boolean;
  pending: Buffer[];
  recorder: ChildProcess | null;
  player: ChildProcess | null;
}

export class PhoneLineRuntime {
  private call: ActiveCall | null = null;
  private busy = false; // a call is being set up or torn down
  private skipRing = false; // this ring was declined; let it forward
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private connected = false;
  private lastError: string | null = null;

  constructor(
    private readonly handlers: PhoneRuntimeHandlers,
    private readonly deps: PhoneDeps = { adbShell, spawnAudio },
  ) {}

  getStatusSnapshot(): { activeCallCount: number; configured: boolean; connected: boolean; lastError: string | null } {
    return {
      activeCallCount: this.call ? 1 : 0,
      configured: true,
      connected: this.connected,
      lastError: this.lastError,
    };
  }

  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    this.started = true;
    this.schedulePoll(0);
  }

  async stop(): Promise<void> {
    this.started = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.call) {
      await this.deps.adbShell(['input', 'keyevent', '6']).catch(() => undefined);
      await this.endCall('Runtime stopped');
    }
  }

  private schedulePoll(delay = POLL_MS): void {
    if (!this.started) {
      return;
    }
    this.timer = setTimeout(() => {
      void this.poll().finally(() => this.schedulePoll());
    }, delay);
    this.timer.unref();
  }

  async poll(): Promise<void> {
    let registry: { state: PhoneCallState; number: string };
    try {
      registry = parseTelephonyRegistry(await this.deps.adbShell(['dumpsys', 'telephony.registry']));
      this.connected = true;
    } catch (error) {
      this.connected = false;
      this.lastError = `adb unavailable: ${error instanceof Error ? error.message : String(error)}`;
      return;
    }

    if (this.busy) {
      return;
    }
    if (registry.state === 0) {
      this.skipRing = false;
    }
    if (registry.state === 1 && !this.call && !this.skipRing) {
      this.busy = true;
      this.skipRing = true;
      await this.startCall(registry.number || 'unknown').finally(() => {
        this.busy = false;
      });
      return;
    }
    if (registry.state === 0 && this.call) {
      await this.endCall('Call ended on the phone');
    }
  }

  private async startCall(phone: string): Promise<void> {
    // Any failure before answering leaves the phone ringing, so carrier forwarding takes the call.
    if (!config.gemini.apiKey) {
      this.lastError = 'GEMINI_API_KEY is missing; not answering.';
      return;
    }

    const id = `phone-${Date.now()}`;
    let preflight: { orgId: string; releaseReservation?: () => void };
    try {
      preflight = await this.handlers.onCallPreflight({ providerCallId: id, phone, direction: 'inbound' });
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      console.warn(`[Phone] Preflight declined ${id}; leaving it to forwarding:`, this.lastError);
      return;
    }

    const call: ActiveCall = { id, answered: false, pending: [], recorder: null, player: null };
    this.call = call;
    const transport: PhoneAudioTransport = {
      sendMulawAudio: (mulawBase64) => {
        const pcm = decodeTwilioMulaw(mulawBase64);
        if (!call.answered) {
          call.pending.push(pcm); // greeting generated before the line is up
          return;
        }
        this.play(call, pcm);
      },
      clearAudio: () => {
        call.pending = [];
        call.player?.kill();
        call.player = null;
      },
    };

    try {
      await this.handlers.onCallReady({ providerCallId: id, phone, direction: 'inbound', orgId: preflight.orgId, transport });
      await this.deps.adbShell(['input', 'keyevent', '5']);
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      console.error(`[Phone] Failed to start ${id}:`, error);
      preflight.releaseReservation?.();
      await this.endCall('Failed to start live session');
      return;
    }
    preflight.releaseReservation?.();

    call.answered = true;
    for (const pcm of call.pending.splice(0)) {
      this.play(call, pcm);
    }
    this.record(call);
    console.log(`[Phone] Answered ${id}`);
  }

  private record(call: ActiveCall): void {
    const recorder = this.deps.spawnAudio('arecord');
    call.recorder = recorder;
    let buffered = Buffer.alloc(0);
    recorder.stdout?.on('data', (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= FRAME_BYTES) {
        const frame = buffered.subarray(0, FRAME_BYTES);
        buffered = buffered.subarray(FRAME_BYTES);
        if (this.call === call) {
          this.handlers.onAudioFrame({ providerCallId: call.id, mulawBase64: encodeTwilioMulaw(frame) });
        }
      }
    });
    recorder.on('error', (error) => {
      this.lastError = `arecord failed: ${error.message}`;
      console.error('[Phone]', this.lastError);
    });
  }

  private play(call: ActiveCall, pcm: Buffer): void {
    if (!call.player) {
      const player = this.deps.spawnAudio('aplay');
      player.on('error', (error) => {
        this.lastError = `aplay failed: ${error.message}`;
        console.error('[Phone]', this.lastError);
      });
      player.stdin?.on('error', () => undefined); // EPIPE after clearAudio kills it
      call.player = player;
    }
    call.player.stdin?.write(pcm);
  }

  private async endCall(reason: string): Promise<void> {
    const call = this.call;
    if (!call) {
      return;
    }
    this.call = null;
    call.recorder?.kill();
    call.player?.kill();
    await this.handlers.onCallEnded({ providerCallId: call.id, reason }).catch((error) => {
      console.error('[Phone] onCallEnded failed:', error);
    });
  }
}
