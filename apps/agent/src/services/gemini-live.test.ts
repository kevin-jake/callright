import { describe, expect, it } from 'vitest';
import { GeminiLiveBridge } from './gemini-live';

function bridgeWithTranscript() {
  const lines: Array<{ speaker: string; text: string }> = [];
  const bridge = new GeminiLiveBridge({
    session: { id: 'call-1', phone: '+630000000000', orgId: 'default' } as any,
    toolService: {} as any,
    sendAudioToCaller: () => undefined,
    clearCallerAudio: () => undefined,
    onTranscript: (line) => lines.push({ speaker: line.speaker, text: line.text }),
    onAction: () => undefined,
  });
  const feed = (serverContent: unknown) =>
    (bridge as any).handleServerMessage({ serverContent });
  return { bridge, lines, feed };
}

describe('GeminiLiveBridge transcripts', () => {
  it('joins the caller deltas into one finished line', async () => {
    const { lines, feed } = bridgeWithTranscript();

    await feed({ inputTranscription: { text: 'May itlog' } });
    await feed({ inputTranscription: { text: ' kayo' } });
    await feed({ inputTranscription: { text: '?', finished: true } });

    expect(lines).toEqual([{ speaker: 'human', text: 'May itlog kayo?' }]);
  });

  it('closes the caller turn when the agent replies, keeping the spoken order', async () => {
    const { lines, feed } = bridgeWithTranscript();

    // This model never sets `finished` on inputTranscription, so without the turnComplete
    // boundary the whole call collapses into one human line.
    await feed({ inputTranscription: { text: 'May itlog kayo?' } });
    await feed({ outputTranscription: { text: 'Opo, meron po.' } });
    await feed({ turnComplete: true });
    await feed({ inputTranscription: { text: 'Salamat po.' } });
    await feed({ outputTranscription: { text: 'Walang anuman.' } });
    await feed({ turnComplete: true });

    expect(lines).toEqual([
      { speaker: 'human', text: 'May itlog kayo?' },
      { speaker: 'agent', text: 'Opo, meron po.' },
      { speaker: 'human', text: 'Salamat po.' },
      { speaker: 'agent', text: 'Walang anuman.' },
    ]);
  });

  it('stamps either side speaking for the silence watchdog', async () => {
    const { bridge, feed } = bridgeWithTranscript();

    expect(bridge.lastSpeechAt).toBeNull();

    // The agent counts too: a long agent turn is not dead air, it is the agent talking.
    await feed({ outputTranscription: { text: 'A-N-N-A for Anna' }, turnComplete: true });
    const afterAgent = bridge.lastSpeechAt;
    expect(afterAgent).toBeTypeOf('number');

    await feed({ inputTranscription: { text: 'Ba-bye' } });
    expect(bridge.lastSpeechAt).toBeGreaterThanOrEqual(afterAgent as number);
  });

  it('joins the agent deltas and flushes on turnComplete', async () => {
    const { lines, feed } = bridgeWithTranscript();

    await feed({ outputTranscription: { text: 'Opo,' } });
    await feed({ outputTranscription: { text: ' meron po.' } });
    await feed({ turnComplete: true });

    expect(lines).toEqual([{ speaker: 'agent', text: 'Opo, meron po.' }]);
  });

  it('falls back to the model parts when there is no output transcription', async () => {
    const { lines, feed } = bridgeWithTranscript();

    await feed({ modelTurn: { parts: [{ text: 'Sige po' }] }, turnComplete: true });

    expect(lines).toEqual([{ speaker: 'agent', text: 'Sige po' }]);
  });

  it('flushes a turn that never reported finished when the session closes', async () => {
    const { bridge, lines, feed } = bridgeWithTranscript();

    await feed({ inputTranscription: { text: 'Salamat po' } });
    bridge.close();

    expect(lines).toEqual([{ speaker: 'human', text: 'Salamat po' }]);
  });
});
