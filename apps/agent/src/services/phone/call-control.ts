import { execFile } from 'node:child_process';
import { config } from '../../config';

// Call control for the Bluetooth phone line. Two interchangeable backends:
// - adb: USB cable, `dumpsys` + keyevents (the phase-1 dev rig; specs/phase-1-free-gates.md).
// - ofono: HFP AT commands over the same Bluetooth pairing that carries the audio, via oFono's
//   D-Bus API. Needs ofonod running and PipeWire's bluez5.hfphsp-backend set to "ofono".
// Selected with PHONE_CALL_CONTROL (default adb).

export type PhoneCallState = 0 | 1 | 2; // TelephonyManager: idle, ringing, off-hook

export interface CallControl {
  name: string;
  pollState: () => Promise<{ state: PhoneCallState; number: string }>;
  answer: () => Promise<void>;
  hangup: () => Promise<void>;
}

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

class AdbCallControl implements CallControl {
  readonly name = 'adb';

  async pollState(): Promise<{ state: PhoneCallState; number: string }> {
    return parseTelephonyRegistry(await adbShell(['dumpsys', 'telephony.registry']));
  }

  async answer(): Promise<void> {
    await adbShell(['input', 'keyevent', '5']);
  }

  async hangup(): Promise<void> {
    await adbShell(['input', 'keyevent', '6']);
  }
}

// busctl ships with systemd, so oFono needs no npm D-Bus client.
function busctl(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('busctl', ['--system', '--json=short', 'call', 'org.ofono', ...args], { timeout: 10000 }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(stdout);
    });
  });
}

interface OfonoVariant {
  type: string;
  data: unknown;
}
type OfonoObjectList = Array<[string, Record<string, OfonoVariant | undefined>]>;

/** GetModems reply: keep only modems that can actually handle voice calls (the HFP phone). */
export function parseOfonoModems(json: string): string[] {
  const modems = (JSON.parse(json) as { data: [OfonoObjectList] }).data[0];
  return modems
    .filter(([, props]) => (props.Interfaces?.data as string[] | undefined)?.includes('org.ofono.VoiceCallManager'))
    .map(([path]) => path);
}

/** GetCalls reply, mapped onto the TelephonyManager-style state the runtime already speaks. */
export function parseOfonoCalls(json: string): { state: PhoneCallState; number: string; incomingPath: string } {
  const calls = (JSON.parse(json) as { data: [OfonoObjectList] }).data[0];
  const incoming = calls.find(([, props]) => props.State?.data === 'incoming' || props.State?.data === 'waiting');
  if (incoming) {
    return { state: 1, number: String(incoming[1].LineIdentification?.data ?? ''), incomingPath: incoming[0] };
  }
  if (calls.length > 0) {
    return { state: 2, number: '', incomingPath: '' };
  }
  return { state: 0, number: '', incomingPath: '' };
}

class OfonoCallControl implements CallControl {
  readonly name = 'ofono';
  private modemPath = '';
  private incomingPath = '';

  async pollState(): Promise<{ state: PhoneCallState; number: string }> {
    const modems = parseOfonoModems(await busctl(['/', 'org.ofono.Manager', 'GetModems']));
    if (modems.length === 0) {
      throw new Error('no oFono voice modem; is the phone connected over Bluetooth?');
    }
    this.modemPath = modems[0];
    const calls = parseOfonoCalls(await busctl([this.modemPath, 'org.ofono.VoiceCallManager', 'GetCalls']));
    this.incomingPath = calls.incomingPath;
    return { state: calls.state, number: calls.number };
  }

  async answer(): Promise<void> {
    if (!this.incomingPath) {
      throw new Error('no ringing call to answer');
    }
    await busctl([this.incomingPath, 'org.ofono.VoiceCall', 'Answer']);
  }

  async hangup(): Promise<void> {
    if (this.modemPath) {
      await busctl([this.modemPath, 'org.ofono.VoiceCallManager', 'HangupAll']);
    }
  }
}

export const defaultCallControl: CallControl =
  config.phone.callControl === 'ofono' ? new OfonoCallControl() : new AdbCallControl();
