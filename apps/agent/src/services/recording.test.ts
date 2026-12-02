import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({
  config: {
    recording: { enabled: true, dir: './recordings' },
  },
}));

import { CallRecorder, buildWav } from './recording';

function pcm(...samples: number[]): Buffer {
  const buffer = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, index) => buffer.writeInt16LE(sample, index * 2));
  return buffer;
}

function readChannels(path: string): { left: number[]; right: number[] } {
  const wav = readFileSync(path);
  const samples = wav.readUInt32LE(40) / 4;
  const left: number[] = [];
  const right: number[] = [];
  for (let index = 0; index < samples; index += 1) {
    left.push(wav.readInt16LE(44 + index * 4));
    right.push(wav.readInt16LE(46 + index * 4));
  }
  return { left, right };
}

describe('buildWav', () => {
  it('interleaves caller left and agent right and pads the shorter channel', () => {
    const wav = buildWav(pcm(1, 2, 3), pcm(7));

    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(wav.readUInt16LE(22)).toBe(2); // channels
    expect(wav.readUInt32LE(24)).toBe(8000); // sample rate
    expect(wav.readUInt32LE(40)).toBe(3 * 2 * 2); // data bytes
    expect(wav.readUInt32LE(4)).toBe(36 + 3 * 2 * 2);

    const samples = [0, 1, 2].map((index) => [
      wav.readInt16LE(44 + index * 4),
      wav.readInt16LE(46 + index * 4),
    ]);
    expect(samples).toEqual([[1, 7], [2, 0], [3, 0]]);
  });
});

describe('CallRecorder', () => {
  it('starts a new agent utterance at the caller clock and appends within it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rec-'));
    const recorder = new CallRecorder('call-1', dir);

    recorder.addCallerPcm(pcm(1, 1, 1, 1));
    recorder.addAgentPcm(pcm(9), 1_000);
    recorder.addAgentPcm(pcm(8), 1_100); // same utterance, no realignment
    recorder.addCallerPcm(pcm(1, 1));
    recorder.addAgentPcm(pcm(7), 9_000); // new utterance, realigned

    expect(recorder.finish()).toBe(join(dir, 'call-1.wav'));
    expect(readChannels(join(dir, 'call-1.wav'))).toEqual({
      left: [1, 1, 1, 1, 1, 1, 0],
      right: [0, 0, 0, 0, 9, 8, 7],
    });
  });

  it('writes nothing when the call carried no audio', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rec-'));
    expect(new CallRecorder('call-empty', dir).finish()).toBeNull();
  });
});
