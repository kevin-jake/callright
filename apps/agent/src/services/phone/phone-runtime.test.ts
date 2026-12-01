import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { config } from '../../config';
import {
  PhoneLineRuntime,
  parseBluezNodeNames,
  parseLinksInto,
  parsePairedDeviceMac,
  type PhoneDeps,
  type PhoneRuntimeHandlers,
} from './phone-runtime';
import { parseOfonoCalls, parseOfonoModems, parseTelephonyRegistry } from './call-control';

// Shape captured from a OnePlus Nord (Android 13); dual-SIM prints one block per slot.
const registry = (state: number, number = '') => `
    mCallState=${state}
    mCallIncomingNumber=${number}
    mServiceState={mVoiceRegState=0(IN_SERVICE)}
    mCallState=0
    mCallIncomingNumber=
    mServiceState={mVoiceRegState=3(POWER_OFF)}
`;

describe('parseTelephonyRegistry', () => {
  it('reads idle, ringing with number, and off-hook', () => {
    expect(parseTelephonyRegistry(registry(0))).toEqual({ state: 0, number: '' });
    expect(parseTelephonyRegistry(registry(1, '09171234567'))).toEqual({ state: 1, number: '09171234567' });
    expect(parseTelephonyRegistry(registry(2))).toEqual({ state: 2, number: '' });
  });

  it('uses the busy slot when the SIM is in slot 2', () => {
    const output = 'mCallState=0\nmCallIncomingNumber=\nmCallState=1\nmCallIncomingNumber=+639171234567\n';
    expect(parseTelephonyRegistry(output)).toEqual({ state: 1, number: '+639171234567' });
  });

  it('treats unparseable output as idle', () => {
    expect(parseTelephonyRegistry('Can\'t find service')).toEqual({ state: 0, number: '' });
  });
});

// busctl --json=short shapes, captured from oFono's HFP docs: GetModems returns a(oa{sv}),
// GetCalls likewise, with variant values wrapped as {type, data}.
describe('parseOfonoModems / parseOfonoCalls', () => {
  const modems = JSON.stringify({
    type: 'a(oa{sv})',
    data: [[
      ['/hfp/org/bluez/hci0/dev_D0_49_7C_A4_30_7E', {
        Powered: { type: 'b', data: true },
        Interfaces: { type: 'as', data: ['org.ofono.VoiceCallManager', 'org.ofono.Handsfree'] },
      }],
      ['/phonesim', { Interfaces: { type: 'as', data: ['org.ofono.SimManager'] } }],
    ]],
  });

  it('keeps only modems that handle voice calls', () => {
    expect(parseOfonoModems(modems)).toEqual(['/hfp/org/bluez/hci0/dev_D0_49_7C_A4_30_7E']);
  });

  const calls = (state: string, line = '') => JSON.stringify({
    type: 'a(oa{sv})',
    data: [[
      ['/hfp/org/bluez/hci0/dev_D0_49_7C_A4_30_7E/voicecall01', {
        State: { type: 's', data: state },
        LineIdentification: { type: 's', data: line },
      }],
    ]],
  });

  it('maps incoming, active, and idle onto the TelephonyManager states', () => {
    expect(parseOfonoCalls(calls('incoming', '09171234567'))).toEqual({
      state: 1,
      number: '09171234567',
      incomingPath: '/hfp/org/bluez/hci0/dev_D0_49_7C_A4_30_7E/voicecall01',
    });
    expect(parseOfonoCalls(calls('active'))).toEqual({ state: 2, number: '', incomingPath: '' });
    expect(parseOfonoCalls(JSON.stringify({ type: 'a(oa{sv})', data: [[]] }))).toEqual({
      state: 0,
      number: '',
      incomingPath: '',
    });
  });
});

function fakeProcess() {
  const proc = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: PassThrough; kill: () => void; killed: boolean };
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
  };
  return proc;
}

function setup(options: { preflight?: () => Promise<{ orgId: string }>; screen?: 'answer' | 'reject' | 'ignore' } = {}) {
  let state = registry(0);
  const log: string[] = [];
  const recorders: ReturnType<typeof fakeProcess>[] = [];
  const deps: PhoneDeps = {
    control: {
      name: 'fake',
      pollState: async () => {
        if (state === 'THROW') {
          throw new Error('no oFono voice modem'); // the link is down
        }
        return parseTelephonyRegistry(state);
      },
      answer: async () => {
        log.push('answer');
      },
      hangup: async () => {
        log.push('hangup');
      },
    },
    listNodes: async () => '"bluez_input.D0_49_7C_A4_30_7E.0" "bluez_output.D0_49_7C_A4_30_7E.1"',
    listLinks: async () => '',
    unlink: async (from, to) => {
      log.push(`unlink ${from} -> ${to}`);
    },
    listPairedDevices: async () => 'Device D0:49:7C:A4:30:7E OnePlus Nord2 5G',
    connectDevice: async (mac) => {
      log.push(`connect ${mac}`);
    },
    spawnAudio: (kind, node) => {
      log.push(`spawn ${kind} ${node}`);
      const proc = fakeProcess();
      if (kind === 'record') {
        recorders.push(proc);
      }
      return proc as never;
    },
  };
  const frames: string[] = [];
  const handlers: PhoneRuntimeHandlers = {
    onAudioFrame: ({ mulawBase64 }) => {
      frames.push(mulawBase64);
    },
    onCallEnded: async ({ reason }) => {
      log.push(`ended: ${reason}`);
    },
    onLinkChanged: async ({ connected }) => {
      log.push(`link ${connected ? 'up' : 'down'}`);
    },
    onCallScreen: async () => options.screen ?? 'answer',
    onCallPreflight: options.preflight ?? (async ({ phone }) => {
      log.push(`preflight ${phone}`);
      return { orgId: 'default' };
    }),
    onCallReady: async ({ transport }) => {
      log.push('ready');
      transport.sendMulawAudio(Buffer.alloc(160, 0xff).toString('base64')); // greeting before answer
    },
  };
  const runtime = new PhoneLineRuntime(handlers, deps);
  return { runtime, log, frames, recorders, setState: (s: string) => { state = s; } };
}

describe('PhoneLineRuntime', () => {
  it('opens the live session before answering, then plays held audio and records', async () => {
    const originalKey = config.gemini.apiKey;
    config.gemini.apiKey = 'test';
    try {
      const { runtime, log, frames, recorders, setState } = setup();
      setState(registry(1, '09171234567'));
      await runtime.poll();
      expect(log).toEqual([
        'preflight 09171234567',
        'ready',
        'answer',
        'spawn play bluez_output.D0_49_7C_A4_30_7E.1',
        'spawn record bluez_input.D0_49_7C_A4_30_7E.0',
      ]);

      recorders[0].stdout.write(Buffer.alloc(320 * 2 + 10)); // two 20 ms frames plus a remainder
      await new Promise((resolve) => setImmediate(resolve));
      expect(frames).toHaveLength(2);

      setState(registry(2));
      await runtime.poll();
      setState(registry(0));
      await runtime.poll();
      expect(log.at(-1)).toBe('ended: Call ended on the phone');
      expect(runtime.getStatusSnapshot().activeCallCount).toBe(0);
    } finally {
      config.gemini.apiKey = originalKey;
    }
  });

  it('leaves a declined ring to forwarding and asks only once per ring', async () => {
    const originalKey = config.gemini.apiKey;
    config.gemini.apiKey = 'test';
    try {
      let asked = 0;
      const { runtime, log, setState } = setup({
        preflight: async () => {
          asked += 1;
          throw new Error('daily cap reached');
        },
      });
      setState(registry(1, '09171234567'));
      await runtime.poll();
      await runtime.poll();
      expect(asked).toBe(1);
      expect(log).toEqual([]); // never answered, never hung up

      setState(registry(0));
      await runtime.poll();
      setState(registry(1, '09171234567'));
      await runtime.poll();
      expect(asked).toBe(2);
    } finally {
      config.gemini.apiKey = originalKey;
    }
  });

  it('rejects a screened-out number and forwards a capped one', async () => {
    const originalKey = config.gemini.apiKey;
    config.gemini.apiKey = 'test';
    try {
      const blocked = setup({ screen: 'reject' });
      blocked.setState(registry(1, '09171234567'));
      await blocked.runtime.poll();
      expect(blocked.log).toEqual(['hangup']); // never reached preflight

      const capped = setup({ screen: 'ignore' });
      capped.setState(registry(1, '09171234567'));
      await capped.runtime.poll();
      expect(capped.log).toEqual([]); // left ringing so the carrier forwards it
    } finally {
      config.gemini.apiKey = originalKey;
    }
  });

  it('hangs up when Bluetooth audio stops mid-call', async () => {
    const originalKey = config.gemini.apiKey;
    config.gemini.apiKey = 'test';
    try {
      const { runtime, log, recorders, setState } = setup();
      setState(registry(1, '09171234567'));
      await runtime.poll();
      setState(registry(2));

      // Capture flowing: the guard keeps resetting however long the call runs.
      for (let i = 0; i < 20; i += 1) {
        recorders[0].stdout.write(Buffer.alloc(320));
        await new Promise((resolve) => setImmediate(resolve));
        await runtime.poll();
      }
      expect(runtime.getStatusSnapshot().activeCallCount).toBe(1);

      // Bluetooth drops: the call is still off-hook, but no bytes arrive.
      for (let i = 0; i < 5; i += 1) {
        await runtime.poll();
      }
      expect(log).not.toContain('hangup');
      await runtime.poll(); // sixth silent poll, ~3 s
      expect(log.at(-2)).toBe('hangup');
      expect(log.at(-1)).toBe('ended: Bluetooth audio stopped mid-call');
      expect(runtime.getStatusSnapshot().activeCallCount).toBe(0);
    } finally {
      config.gemini.apiKey = originalKey;
    }
  });

  const pollTimes = async (runtime: { poll: () => Promise<void> }, times: number) => {
    for (let i = 0; i < times; i += 1) {
      await runtime.poll();
    }
  };

  it('backs off between reconnects, alerts the owner once, and recovers', async () => {
    const { runtime, log, setState } = setup();
    setState('THROW');
    await runtime.poll();
    expect(log).toEqual(['connect D0:49:7C:A4:30:7E']); // first attempt is immediate, no alert yet
    expect(runtime.getStatusSnapshot().connected).toBe(false);

    await pollTimes(runtime, 20); // ~10 s before the second attempt
    expect(log).toHaveLength(1);
    await runtime.poll();
    expect(log).toEqual(['connect D0:49:7C:A4:30:7E', 'link down', 'connect D0:49:7C:A4:30:7E']);

    await pollTimes(runtime, 40); // the gap doubled, so 20 more polls are not enough
    expect(log).toHaveLength(3);
    await runtime.poll();
    expect(log.at(-1)).toBe('connect D0:49:7C:A4:30:7E');
    expect(log.filter((line) => line === 'link down')).toHaveLength(1); // one alert per outage

    setState(registry(0));
    await runtime.poll();
    expect(runtime.getStatusSnapshot().connected).toBe(true);
    expect(log.at(-1)).toBe('link up');

    setState('THROW');
    await runtime.poll(); // the backoff reset on success, so it retries at once
    expect(log.at(-1)).toBe('connect D0:49:7C:A4:30:7E');
  });

  it('never gives up retrying, so a phone switched off for hours still comes back', async () => {
    const { runtime, log, setState } = setup();
    setState('THROW');
    await pollTimes(runtime, 5000); // ~40 min at POLL_MS
    const attempts = log.filter((line) => line.startsWith('connect')).length;
    expect(attempts).toBeGreaterThan(5); // still trying
    expect(attempts).toBeLessThan(20); // but at the ceiling, not every poll

    setState(registry(0));
    await runtime.poll();
    expect(runtime.getStatusSnapshot().connected).toBe(true);
  });

  it('ends a call the link died under, and leaves the pairing alone until it is over', async () => {
    const originalKey = config.gemini.apiKey;
    config.gemini.apiKey = 'test';
    try {
      const { runtime, log, recorders, setState } = setup();
      setState(registry(1, '09171234567'));
      await runtime.poll();

      // Audio has to have flowed once: before the first captured byte the guard allows a much
      // longer startup window, because a slow SCO is not a dead link.
      recorders[0].stdout.write(Buffer.alloc(320));
      setState(registry(2, '09171234567'));
      await runtime.poll();

      setState('THROW'); // oFono itself vanished mid-call, so poll() never reaches the state checks

      for (let i = 0; i < 5; i += 1) {
        await runtime.poll();
      }
      expect(log).not.toContain('connect D0:49:7C:A4:30:7E');

      // Sixth silent poll: the call is ended first, and only then is the pairing renegotiated.
      await runtime.poll();
      expect(log).toContain('ended: Bluetooth audio stopped mid-call');
      expect(log.at(-1)).toBe('connect D0:49:7C:A4:30:7E');
      expect(runtime.getStatusSnapshot().activeCallCount).toBe(0);
    } finally {
      config.gemini.apiKey = originalKey;
    }
  });

  it('does not answer without a Gemini key', async () => {
    const originalKey = config.gemini.apiKey;
    config.gemini.apiKey = '';
    try {
      const { runtime, log, setState } = setup();
      setState(registry(1, '09171234567'));
      await runtime.poll();
      expect(log).toEqual([]);
    } finally {
      config.gemini.apiKey = originalKey;
    }
  });
});

describe('parsePairedDeviceMac', () => {
  it('reads the address out of a bluetoothctl listing', () => {
    expect(parsePairedDeviceMac('Device D0:49:7C:A4:30:7E OnePlus Nord2 5G\n')).toBe('D0:49:7C:A4:30:7E');
  });

  it('is empty when nothing is paired, so reconnect reports it instead of calling connect', () => {
    expect(parsePairedDeviceMac('')).toBe('');
  });
});

// Real `pw-cli ls Node` fragment: the trailing index is assigned per call, so it cannot be
// hardcoded, and the built-in devices must not be mistaken for the phone.
describe('parseBluezNodeNames', () => {
  const sample = `
	id 50, type PipeWire:Interface:Node/3
 		node.name = "alsa_output.pci-0000_00_1f.3.analog-stereo"
	id 82, type PipeWire:Interface:Node/3
 		node.name = "bluez_input.D0_49_7C_A4_30_7E.0"
	id 38, type PipeWire:Interface:Node/3
 		node.name = "bluez_output.D0_49_7C_A4_30_7E.1"
`;

  it('finds the HFP pair and ignores the built-in card', () => {
    expect(parseBluezNodeNames(sample)).toEqual({
      source: 'bluez_input.D0_49_7C_A4_30_7E.0',
      sink: 'bluez_output.D0_49_7C_A4_30_7E.1',
    });
  });

  it('reports nothing when no call is up, so the caller waits instead of getting the wrong device', () => {
    expect(parseBluezNodeNames('node.name = "alsa_input.pci-0000_00_1f.3.analog-stereo"')).toEqual({
      source: '',
      sink: '',
    });
  });
});

// Wireplumber wires the default source into the HFP uplink, which would send this box's
// microphone to the caller. Observed in phase 2; see specs/phase-2-audio-loop.md.
describe('parseLinksInto', () => {
  const sample = `alsa_input.pci-0000_00_1f.3.analog-stereo:capture_FL
  |-> bluez_output.D0_49_7C_A4_30_7E.1:input_FL
alsa_input.pci-0000_00_1f.3.analog-stereo:capture_FR
  |-> bluez_output.D0_49_7C_A4_30_7E.1:input_FR
bluez_input.D0_49_7C_A4_30_7E.0:output_FL
  |-> some-recorder:input_FL
`;

  it('returns only the links feeding the HFP sink', () => {
    expect(parseLinksInto(sample, 'bluez_output.D0_49_7C_A4_30_7E.1')).toEqual([
      ['alsa_input.pci-0000_00_1f.3.analog-stereo:capture_FL', 'bluez_output.D0_49_7C_A4_30_7E.1:input_FL'],
      ['alsa_input.pci-0000_00_1f.3.analog-stereo:capture_FR', 'bluez_output.D0_49_7C_A4_30_7E.1:input_FR'],
    ]);
  });

  it('is empty when nothing else is feeding the sink', () => {
    expect(parseLinksInto(sample, 'bluez_output.AA_BB_CC_DD_EE_FF.1')).toEqual([]);
  });
});
