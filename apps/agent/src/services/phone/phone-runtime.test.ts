import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { config } from '../../config';
import { PhoneLineRuntime, parseTelephonyRegistry, type PhoneDeps, type PhoneRuntimeHandlers } from './phone-runtime';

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
    adbShell: async (args) => {
      if (args[0] === 'dumpsys') {
        return state;
      }
      log.push(args.join(' '));
      return '';
    },
    spawnAudio: (command) => {
      log.push(`spawn ${command}`);
      const proc = fakeProcess();
      if (command === 'arecord') {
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
      expect(log).toEqual(['preflight 09171234567', 'ready', 'input keyevent 5', 'spawn aplay', 'spawn arecord']);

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
