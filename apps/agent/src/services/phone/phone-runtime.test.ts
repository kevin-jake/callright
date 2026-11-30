import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { config } from '../../config';
import {
  PhoneLineRuntime,
  parseBluezNodeNames,
  parseLinksInto,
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

function setup(options: { preflight?: () => Promise<{ orgId: string }> } = {}) {
  let state = registry(0);
  const log: string[] = [];
  const recorders: ReturnType<typeof fakeProcess>[] = [];
  const deps: PhoneDeps = {
    control: {
      name: 'fake',
      pollState: async () => parseTelephonyRegistry(state),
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
