import { describe, expect, it } from 'vitest';
import { agentPcmForLink, linkFrameBytes, linkFrameToMulaw } from './phone-runtime';
import { decodeTwilioMulaw } from '../audio';

/** A 20 ms tone at the given rate, so a wrong rate shows up as a wrong length. */
function tone(rate: number): Buffer {
  const samples = rate / 50;
  const buffer = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    buffer.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), i * 2);
  }
  return buffer;
}

describe('link rate conversion', () => {
  it('sizes a 20 ms frame from the link rate', () => {
    expect(linkFrameBytes(8000)).toBe(320);
    expect(linkFrameBytes(16000)).toBe(640);
  });

  // The 2026-12-08 failure: a 16 kHz frame read as 8 kHz halves the caller's pitch, so the
  // recognizer gets nothing usable even though the level looks fine.
  it('brings a wideband frame down to 8 kHz mulaw', () => {
    const mulaw = linkFrameToMulaw(tone(16000), 16000);
    // 20 ms at 8 kHz is 160 samples, one mulaw byte each.
    expect(decodeTwilioMulaw(mulaw)).toHaveLength(320);
  });

  it('passes a narrowband frame through untouched', () => {
    const mulaw = linkFrameToMulaw(tone(8000), 8000);
    expect(decodeTwilioMulaw(mulaw)).toHaveLength(320);
  });

  it('takes the agent up to the link rate so it is not played double speed', () => {
    const pcm8k = tone(8000);
    expect(agentPcmForLink(pcm8k, 16000)).toHaveLength(pcm8k.length * 2);
    expect(agentPcmForLink(pcm8k, 8000)).toBe(pcm8k);
  });
});
