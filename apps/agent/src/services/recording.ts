import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config';

// Call recording for the consent the agent gives the caller out loud. Both directions pass
// through GeminiLiveBridge as 8 kHz PCM, so one recorder there covers every telephony provider.

const SAMPLE_RATE = 8000;
const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2;
// The caller channel is the clock: SCO (and every provider's stream) is constant bitrate, so it
// advances at real time even when nobody speaks. Gemini hands back a whole utterance faster than
// real time, so agent audio waits in a queue and is drained against that clock -- which is also
// when the caller actually hears it, since the transport paces playback the same way. A live
// 61 s call wrote a 72 s file before this: appending agent audio as it arrived let the agent
// channel run ahead of the caller's, and the two sides drifted apart.
// shortcut: the call is mixed in memory and written on hangup, ~32 KB/s for one call. Switch to a
// streaming writer if several lines ever record at once, or if calls run past this cap.
const MAX_BYTES_PER_CHANNEL = 30 * 60 * SAMPLE_RATE * BYTES_PER_SAMPLE;

/** Stereo WAV, caller left and agent right, each channel padded out to the longer one. */
export function buildWav(left: Buffer, right: Buffer): Buffer {
  const channelBytes = Math.max(left.length, right.length);
  const samples = Math.floor(channelBytes / BYTES_PER_SAMPLE);
  const dataBytes = samples * CHANNELS * BYTES_PER_SAMPLE;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE, 28);
  header.writeUInt16LE(CHANNELS * BYTES_PER_SAMPLE, 32);
  header.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataBytes, 40);

  const data = Buffer.alloc(dataBytes);
  for (let sample = 0; sample < samples; sample += 1) {
    const from = sample * BYTES_PER_SAMPLE;
    const to = sample * CHANNELS * BYTES_PER_SAMPLE;
    data.writeInt16LE(from + 1 < left.length ? left.readInt16LE(from) : 0, to);
    data.writeInt16LE(from + 1 < right.length ? right.readInt16LE(from) : 0, to + BYTES_PER_SAMPLE);
  }

  return Buffer.concat([header, data]);
}

export class CallRecorder {
  private readonly caller: Buffer[] = [];
  private readonly agent: Buffer[] = [];
  private agentQueue: Buffer[] = [];
  private callerBytes = 0;
  private agentBytes = 0;

  constructor(private readonly callId: string, private readonly dir = config.recording.dir) {}

  static start(callId: string): CallRecorder | null {
    return config.recording.enabled ? new CallRecorder(callId) : null;
  }

  addCallerPcm(pcm: Buffer): void {
    if (this.callerBytes + pcm.length > MAX_BYTES_PER_CHANNEL) {
      return;
    }
    this.caller.push(pcm);
    this.callerBytes += pcm.length;
    this.drainAgent(pcm.length);
  }

  addAgentPcm(pcm: Buffer): void {
    this.agentQueue.push(pcm);
  }

  /** Moves up to `bytes` of queued agent audio onto the timeline, padding with silence if idle. */
  private drainAgent(bytes: number): void {
    let remaining = bytes;
    while (remaining > 0 && this.agentQueue.length > 0) {
      const head = this.agentQueue[0];
      if (head.length <= remaining) {
        this.agent.push(head);
        this.agentBytes += head.length;
        remaining -= head.length;
        this.agentQueue.shift();
        continue;
      }
      this.agent.push(head.subarray(0, remaining));
      this.agentBytes += remaining;
      this.agentQueue[0] = head.subarray(remaining);
      remaining = 0;
    }

    if (remaining > 0) {
      this.agent.push(Buffer.alloc(remaining));
      this.agentBytes += remaining;
    }
  }

  /** The saved path, or null when the call carried no audio (simulated calls, instant hangups). */
  finish(): string | null {
    // Whatever the agent was still saying when the line dropped, rather than truncating it.
    for (const chunk of this.agentQueue) {
      this.agent.push(chunk);
      this.agentBytes += chunk.length;
    }
    this.agentQueue = [];

    if (!this.callerBytes && !this.agentBytes) {
      return null;
    }

    const path = join(this.dir, `${this.callId}.wav`);
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(path, buildWav(Buffer.concat(this.caller), Buffer.concat(this.agent)));
    } catch (error) {
      console.error(
        '[Recording] Failed to save call recording:',
        error instanceof Error ? error.message : error,
      );
      return null;
    }

    this.caller.length = 0;
    this.agent.length = 0;
    this.callerBytes = 0;
    this.agentBytes = 0;
    return path;
  }
}
