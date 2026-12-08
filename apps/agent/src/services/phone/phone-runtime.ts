import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { config } from '../../config';
import { decodeTwilioMulaw, encodeTwilioMulaw, resamplePcm16 } from '../audio';
import { defaultCallControl, type CallControl, type PhoneCallState } from './call-control';

export type { PhoneCallState } from './call-control';

// One paired phone: a CallControl backend (adb over USB, or oFono over the same Bluetooth
// pairing) drives the call, Bluetooth HFP carries the audio.
// See services/phone/call-control.ts for the backends and specs/phase-2-audio-loop.md for the
// audio path, which is not ALSA: PipeWire publishes a bluez_input./bluez_output. pair that exists
// only while a call is up, so the node names are resolved after answering, never configured.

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
  onLinkChanged: (payload: { connected: boolean; detail: string }) => Promise<void>;
  // 'reject' hangs up (a blocked number), 'ignore' leaves the phone ringing so the carrier's
  // forwarding rule takes the call (the daily cap). The DB lives on the other side of this hook.
  onCallScreen: (payload: { phone: string }) => Promise<'answer' | 'reject' | 'ignore'>;
  onCallEnded: (payload: { providerCallId: string; reason: string }) => Promise<void>;
  onCallPreflight: (payload: CallPreflightPayload) => Promise<{ orgId: string; releaseReservation?: () => void }>;
  onCallReady: (payload: CallPreflightPayload & { orgId: string; transport: PhoneAudioTransport }) => Promise<void>;
}

export interface PhoneDeps {
  control: CallControl;
  listNodes: () => Promise<string>;
  listLinks: () => Promise<string>;
  unlink: (from: string, to: string) => Promise<void>;
  spawnAudio: (kind: 'record' | 'play', node: string) => ChildProcess;
  listPairedDevices: () => Promise<string>;
  connectDevice: (mac: string) => Promise<void>;
}

const POLL_MS = 500;
// What the agent, the Gemini bridge and the recorder all speak. The Bluetooth link may run at a
// different rate (config.phone.scoRate), so this layer converts at both edges.
const SAMPLE_RATE = 8000;
const LINK_RATE = config.phone.scoRate || SAMPLE_RATE;
const FRAME_BYTES = (LINK_RATE / 50) * 2; // 20 ms of 16-bit mono at the link's rate; see linkFrameBytes()
const NODE_WAIT_MS = 8000; // SCO comes up a second or two after answering
// SCO is constant-bitrate, so a silent caller still delivers frames and "no bytes at all" can
// only mean the link is gone. Counted in polls, not milliseconds, so the guard needs no clock.
const SILENT_POLLS_MAX = 6; // ~3 s at POLL_MS
// Before the first captured byte the same count would kill a call whose SCO is merely slow to
// start streaming, which is how a fresh call died after 3 s. Once audio has been seen, a gap
// really is the link going away.
const STARTUP_SILENT_POLLS_MAX = 24; // ~12 s at POLL_MS
const RECONNECT_EVERY_POLLS = 20; // ~10 s before the first retry, then doubling
const RECONNECT_MAX_POLLS = 600; // ~5 min ceiling. Not a give-up: a phone that was switched off
// for an hour must still bring the line back by itself, so retries slow down but never stop.
const LINK_DOWN_ALERT_ATTEMPT = 2; // alert once a retry has already failed, not on one bad poll
// shortcut: audio hops through 8 kHz mulaw so the Gemini bridge is reused unchanged. Phase 2
// measured the link doing 16 kHz with mSBC, so this now throws away half the band before Gemini;
// switch to 16 kHz PCM straight in if Taglish recognition disappoints.

/**
 * One captured 20 ms frame, converted to the 8 kHz mulaw everything above this layer speaks.
 * The link may be CVSD (8 kHz) or mSBC (16 kHz) and the handset chooses per call, so the rate is
 * a parameter rather than an assumption: reading 16 kHz as 8 kHz halves the caller's pitch and
 * the recognizer hears nothing it can use, at a level that looks perfectly healthy.
 */
export function linkFrameToMulaw(frame: Buffer, linkRate = LINK_RATE): string {
  const pcm8k = linkRate === SAMPLE_RATE ? frame : resamplePcm16(frame, linkRate, SAMPLE_RATE);
  return encodeTwilioMulaw(pcm8k);
}

/** The agent's 8 kHz speech, converted up to whatever the link runs at before playback. */
export function agentPcmForLink(pcm8k: Buffer, linkRate = LINK_RATE): Buffer {
  return linkRate === SAMPLE_RATE ? pcm8k : resamplePcm16(pcm8k, SAMPLE_RATE, linkRate);
}

/** Bytes in one 20 ms frame at the link's rate. */
export function linkFrameBytes(linkRate = LINK_RATE): number {
  return (linkRate / 50) * 2;
}

/**
 * The phone's address out of `bluetoothctl devices Paired`. Android reconnects to a paired
 * hands-free unit on its own most of the time, but not always, and nothing in BlueZ retries from
 * this side. Only one phone is ever paired, so the first address wins -- the same assumption
 * parseBluezNodeNames already makes.
 */
export function parsePairedDeviceMac(output: string): string {
  return output.match(/\b(?:[0-9A-F]{2}:){5}[0-9A-F]{2}\b/i)?.[0] || '';
}

/**
 * Picks the HFP node pair out of `pw-cli ls Node`. The trailing number is a per-call index, so
 * the names cannot be hardcoded. Only one phone is ever paired, so the first match wins.
 */
export function parseBluezNodeNames(output: string): { source: string; sink: string } {
  const find = (prefix: string) =>
    output.match(new RegExp(`${prefix}\\.[0-9A-Fa-f_]{17}\\.\\d+`))?.[0] || '';
  return { source: find('bluez_input'), sink: find('bluez_output') };
}

/**
 * Every link feeding `sink` in `pw-link -l` output. Wireplumber's hands-free policy wires the
 * default source into the HFP uplink, which would transmit this box's microphone to the caller,
 * so the runtime drops whatever it finds before it plays anything of its own.
 * Under the oFono backend nothing is pre-wired, so this finds nothing; kept as a guard in case a
 * future wireplumber or oFono starts pre-wiring again.
 */
export function parseLinksInto(output: string, sink: string): Array<[string, string]> {
  const links: Array<[string, string]> = [];
  let from = '';
  for (const line of output.split('\n')) {
    if (/^\S/.test(line)) {
      from = line.trim();
      continue;
    }
    const to = line.match(/\|->\s*(\S+)/)?.[1];
    if (to && from && to.startsWith(`${sink}:`)) {
      links.push([from, to]);
    }
  }
  return links;
}

// pw-cat, not arecord/aplay: the HFP nodes are PipeWire-only and never appear as ALSA devices.
// --target must be a node NAME; an object.id is accepted and then silently ignored, which falls
// back to the default device and looks like working-but-wrong audio (specs/phase-2-audio-loop.md).
function spawnAudio(kind: 'record' | 'play', node: string): ChildProcess {
  const args = [
    kind === 'record' ? '-r' : '-p',
    '--raw',
    '--target', node,
    '--rate', String(LINK_RATE),
    '--channels', '1',
    '--format', 's16',
    '--latency', '20ms',
    '-',
  ];
  return spawn('pw-cat', args, {
    stdio: kind === 'record' ? ['ignore', 'pipe', 'inherit'] : ['pipe', 'ignore', 'inherit'],
  });
}

function pwExec(command: string, args: string[], timeout = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(stdout);
    });
  });
}

const defaultDeps: PhoneDeps = {
  control: defaultCallControl,
  listNodes: () => pwExec('pw-cli', ['ls', 'Node']),
  listLinks: () => pwExec('pw-link', ['-l']),
  unlink: async (from, to) => {
    await pwExec('pw-link', ['-d', from, to]).catch(() => undefined);
  },
  spawnAudio,
  listPairedDevices: () => pwExec('bluetoothctl', ['devices', 'Paired']),
  // Blocks until the phone answers the connection or BlueZ gives up, hence the longer timeout.
  connectDevice: async (mac) => {
    await pwExec('bluetoothctl', ['connect', mac], 20000);
  },
};

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface ActiveCall {
  id: string;
  answered: boolean;
  pending: Buffer[];
  recorder: ChildProcess | null;
  player: ChildProcess | null;
  source: string;
  sink: string;
  sawAudio: boolean; // capture seen since the last poll; drives the dropout guard
  silentPolls: number;
  everSawAudio: boolean;
}

export class PhoneLineRuntime {
  private call: ActiveCall | null = null;
  private busy = false; // a call is being set up or torn down
  private skipRing = false; // this ring was declined; let it forward
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private connected = false;
  private lastError: string | null = null;
  private reconnectCountdown = 0; // polls to wait before the next reconnect attempt
  private reconnectAttempts = 0;
  private linkDownAlerted = false; // one alert per outage, not one per attempt

  constructor(
    private readonly handlers: PhoneRuntimeHandlers,
    private readonly deps: PhoneDeps = defaultDeps,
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
      await this.deps.control.hangup().catch(() => undefined);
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
      registry = await this.deps.control.pollState();
      this.connected = true;
      this.reconnectCountdown = 0;
      this.reconnectAttempts = 0;
      if (this.linkDownAlerted) {
        this.linkDownAlerted = false;
        await this.alertLink(true, 'The phone line is back on Bluetooth and answering again.');
      }
    } catch (error) {
      this.connected = false;
      this.lastError = `${this.deps.control.name} unavailable: ${error instanceof Error ? error.message : String(error)}`;
      // The link went down. If it went down mid-call the state checks below are unreachable, so
      // the dropout guard has to run from here too or a silent call would be held forever.
      if (this.call?.answered) {
        await this.checkAudioFlow(this.call);
      }
      await this.tryReconnect();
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
      return;
    }
    if (registry.state === 2 && this.call?.answered) {
      await this.checkAudioFlow(this.call);
    }
  }

  /**
   * Re-establishes the pairing after a drop, so a 3 a.m. disconnect does not leave a dead line
   * until someone notices. Throttled, because `bluetoothctl connect` against an absent phone
   * blocks for seconds and a failed attempt is worth retrying slowly, not every poll.
   */
  private async tryReconnect(): Promise<void> {
    if (this.call) {
      return; // never renegotiate the link underneath a call that is still being torn down
    }
    if (this.reconnectCountdown > 0) {
      this.reconnectCountdown -= 1;
      return;
    }
    // Back off so a phone that is simply switched off does not log every 10 s all night.
    this.reconnectAttempts += 1;
    this.reconnectCountdown = Math.min(
      RECONNECT_EVERY_POLLS * 2 ** (this.reconnectAttempts - 1),
      RECONNECT_MAX_POLLS,
    );
    if (this.reconnectAttempts === LINK_DOWN_ALERT_ATTEMPT && !this.linkDownAlerted) {
      this.linkDownAlerted = true;
      await this.alertLink(false, `The phone line lost Bluetooth and is not answering calls. ${this.lastError ?? ''}`.trim());
    }

    const mac = parsePairedDeviceMac(await this.deps.listPairedDevices().catch(() => ''));
    if (!mac) {
      this.lastError = 'no paired Bluetooth phone; pair it once with bluetoothctl';
      return;
    }
    console.warn(`[Phone] ${this.deps.control.name} is down; reconnecting ${mac}`);
    await this.deps.connectDevice(mac).catch((error) => {
      this.lastError = `reconnect to ${mac} failed: ${error instanceof Error ? error.message : String(error)}`;
      console.warn(`[Phone] ${this.lastError}`);
    });
  }

  /** Best effort: an unreachable owner must not stop the runtime from retrying the link. */
  private async alertLink(connected: boolean, detail: string): Promise<void> {
    await this.handlers.onLinkChanged({ connected, detail }).catch((error) => {
      console.error('[Phone] onLinkChanged failed:', error);
    });
  }

  /**
   * When Bluetooth drops mid-call the phone moves the audio to its own earpiece: the caller hears
   * nothing, the call stays up, and the live session keeps billing. Nothing in the call state says
   * so, because the call really is still connected -- only the vanished capture stream does.
   */
  private async checkAudioFlow(call: ActiveCall): Promise<void> {
    if (call.sawAudio) {
      call.sawAudio = false;
      call.everSawAudio = true;
      call.silentPolls = 0;
      return;
    }
    call.silentPolls += 1;
    const limit = call.everSawAudio ? SILENT_POLLS_MAX : STARTUP_SILENT_POLLS_MAX;
    if (call.silentPolls < limit) {
      return;
    }
    this.lastError = `Bluetooth audio ${call.everSawAudio ? 'stopped' : 'never started'} for ${(limit * POLL_MS) / 1000} s`;
    console.error(`[Phone] ${this.lastError}; hanging up ${call.id}`);
    await this.deps.control.hangup().catch(() => undefined);
    await this.endCall('Bluetooth audio stopped mid-call');
  }

  private async startCall(phone: string): Promise<void> {
    // Screened before anything else, so a blocked number is still rejected on a box with no
    // Gemini key. A screening failure must not take the line down, so it falls through to answer.
    const screen = await this.handlers.onCallScreen({ phone }).catch((error) => {
      console.error('[Phone] onCallScreen failed:', error);
      return 'answer' as const;
    });
    if (screen !== 'answer') {
      console.log(`[Phone] Not answering this call: ${screen}`);
      if (screen === 'reject') {
        await this.deps.control.hangup().catch(() => undefined);
      }
      return;
    }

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

    const call: ActiveCall = {
      id,
      answered: false,
      pending: [],
      recorder: null,
      player: null,
      source: '',
      sink: '',
      sawAudio: false,
      everSawAudio: false,
      silentPolls: 0,
    };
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
        call.player?.stdin?.end();
        call.player?.kill('SIGKILL');
        call.player = null;
      },
    };

    try {
      await this.handlers.onCallReady({ providerCallId: id, phone, direction: 'inbound', orgId: preflight.orgId, transport });
      await this.deps.control.answer();
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      console.error(`[Phone] Failed to start ${id}:`, error);
      preflight.releaseReservation?.();
      await this.endCall('Failed to start live session');
      return;
    }
    preflight.releaseReservation?.();

    // The line is up now, so a failure past this point means hanging up rather than forwarding.
    try {
      const nodes = await this.waitForAudioNodes();
      call.source = nodes.source;
      call.sink = nodes.sink;
      await this.claimSink(nodes.sink);
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      console.error(`[Phone] No Bluetooth audio for ${id}:`, this.lastError);
      await this.deps.control.hangup().catch(() => undefined);
      await this.endCall('Bluetooth audio never came up');
      return;
    }

    call.answered = true;
    for (const pcm of call.pending.splice(0)) {
      this.play(call, pcm);
    }
    this.record(call);
    console.log(`[Phone] Answered ${id} on ${call.source} / ${call.sink}`);
  }

  /** The HFP nodes appear a beat after the SCO link opens, so poll instead of assuming. */
  private async waitForAudioNodes(): Promise<{ source: string; sink: string }> {
    const deadline = Date.now() + NODE_WAIT_MS;
    for (;;) {
      const found = parseBluezNodeNames(await this.deps.listNodes().catch(() => ''));
      const source = config.phone.audioSource || found.source;
      const sink = config.phone.audioSink || found.sink;
      if (source && sink) {
        return { source, sink };
      }
      if (Date.now() >= deadline) {
        throw new Error(`HFP audio nodes did not appear within ${NODE_WAIT_MS} ms`);
      }
      await delay(250);
    }
  }

  private async claimSink(sink: string): Promise<void> {
    const links = parseLinksInto(await this.deps.listLinks().catch(() => ''), sink);
    for (const [from, to] of links) {
      console.log(`[Phone] Dropping ${from} -> ${to} so only the agent is heard`);
      await this.deps.unlink(from, to);
    }
  }

  private record(call: ActiveCall): void {
    const recorder = this.deps.spawnAudio('record', call.source);
    call.recorder = recorder;
    let buffered = Buffer.alloc(0);
    recorder.stdout?.on('data', (chunk: Buffer) => {
      call.sawAudio = true;
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= FRAME_BYTES) {
        const frame = buffered.subarray(0, FRAME_BYTES);
        buffered = buffered.subarray(FRAME_BYTES);
        if (this.call === call) {
          this.handlers.onAudioFrame({ providerCallId: call.id, mulawBase64: linkFrameToMulaw(frame) });
        }
      }
    });
    recorder.on('error', (error) => {
      this.lastError = `capture failed: ${error.message}`;
      console.error('[Phone]', this.lastError);
    });
  }

  private play(call: ActiveCall, pcm8k: Buffer): void {
    const pcm = agentPcmForLink(pcm8k);
    if (!call.player) {
      const player = this.deps.spawnAudio('play', call.sink);
      player.on('error', (error) => {
        this.lastError = `playback failed: ${error.message}`;
        console.error('[Phone]', this.lastError);
      });
      player.stdin?.on('error', () => undefined); // EPIPE after clearAudio kills it
      call.player = player;
    }
    call.player.stdin?.write(pcm);
  }

  private killAudio(call: ActiveCall): void {
    call.recorder?.kill('SIGKILL');
    call.player?.stdin?.end();
    call.player?.kill('SIGKILL');
    call.recorder = null;
    call.player = null;
  }

  private async endCall(reason: string): Promise<void> {
    const call = this.call;
    if (!call) {
      return;
    }
    this.call = null;
    // SIGKILL, not SIGTERM: a pw-cat player survived a terminate here and held the HFP sink open
    // for minutes, which kept SCO up and left the *next* call attached to a source nobody fed.
    this.killAudio(call);
    await this.handlers.onCallEnded({ providerCallId: call.id, reason }).catch((error) => {
      console.error('[Phone] onCallEnded failed:', error);
    });
  }
}
