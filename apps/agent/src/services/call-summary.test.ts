import { describe, expect, it } from 'vitest';
import { config } from '../config';
import { buildOwnerBlock, summarizeCallForOwner } from './call-summary';
import type { TranscriptLine } from '../types';

const TRANSCRIPT: TranscriptLine[] = [
  { speaker: 'agent', text: 'Hello, this is the AI assistant. This call is recorded.', timestamp: '' },
  { speaker: 'human', text: 'Hi, this is Ramon the aircon technician, can he call me back?', timestamp: '' },
  { speaker: 'agent', text: 'Of course, what time are you free?', timestamp: '' },
];

function withApiKey<T>(key: string, run: () => T): T {
  const original = config.gemini.apiKey;
  config.gemini.apiKey = key;
  try {
    return run();
  } finally {
    config.gemini.apiKey = original;
  }
}

function geminiReply(text: string): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), {
      status: 200,
    })) as unknown as typeof fetch;
}

describe('summarizeCallForOwner', () => {
  it('returns only the five owner lines', async () => {
    const spy = geminiReply(
      'Here you go:\nFor: Kevin Jake\nWho: Ramon (aircon technician)\nWhat: Wants a callback about aircon cleaning\nWhen: Not given\nContact Number: +639170000000\nHope that helps!',
    );

    const block = await withApiKey('key', () =>
      summarizeCallForOwner({ transcript: TRANSCRIPT, phone: '+639170000000' }, spy),
    );

    expect(block).toBe(
      'For: Kevin Jake\nWho: Ramon (aircon technician)\nWhat: Wants a callback about aircon cleaning\nWhen: Not given\nContact Number: +639170000000',
    );
  });

  // The whole point of this module: never push the transcript the owner complained about.
  it('falls back to the caller opening line, not the transcript, when the model fails', async () => {
    const failing = (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch;

    const block = await withApiKey('key', () =>
      summarizeCallForOwner({ transcript: TRANSCRIPT, phone: '+639170000000' }, failing),
    );

    expect(block).toBe(
      'For: Unclear\nWho: Unknown caller\nWhat: Hi, this is Ramon the aircon technician, can he call me back?\nWhen: Not given\nContact Number: +639170000000',
    );
    expect(block.split('\n')).toHaveLength(5);
    expect(block).not.toContain('Of course, what time are you free?');
  });

  it('does not call the model when nobody spoke', async () => {
    let called = false;
    const spy = (async () => {
      called = true;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    const block = await withApiKey('key', () =>
      summarizeCallForOwner({ transcript: [], phone: '+639170000000' }, spy),
    );

    expect(called).toBe(false);
    expect(block).toContain('What: No conversation captured');
  });

  it('builds a block with placeholders for missing fields', () => {
    expect(buildOwnerBlock({ who: '', what: '', when: '', phone: '' })).toBe(
      'For: Unclear\nWho: Unknown caller\nWhat: Not clear from the call\nWhen: Not given\nContact Number: Unknown',
    );
  });

  // The live line pushed "Who: 550538324" for a caller who never spoke; the number is already on
  // the Contact Number line, so as a name it is just noise.
  it('does not pass the caller number off as a name', async () => {
    const spy = geminiReply(
      'For: Unclear\nWho: 550538324\nWhat: Nothing said\nWhen: Not given\nContact Number: +639550538324',
    );

    const block = await withApiKey('key', () =>
      summarizeCallForOwner({ transcript: TRANSCRIPT, phone: '+639550538324' }, spy),
    );

    expect(block).toContain('Who: Unknown caller');
    expect(block).toContain('Contact Number: +639550538324');
  });

  it('keeps a real name that happens to sit next to a number', async () => {
    const spy = geminiReply(
      'For: Sheena\nWho: Ramon (0917 555 0123)\nWhat: Aircon\nWhen: Not given\nContact Number: +639175550123',
    );

    const block = await withApiKey('key', () =>
      summarizeCallForOwner({ transcript: TRANSCRIPT, phone: '+639175550123' }, spy),
    );

    expect(block).toContain('Who: Ramon (0917 555 0123)');
  });

  it('fills in an Unclear For line when the model omits it', async () => {
    const spy = geminiReply(
      'Who: Ramon\nWhat: Aircon cleaning\nWhen: Not given\nContact Number: +639170000000',
    );

    const block = await withApiKey('key', () =>
      summarizeCallForOwner({ transcript: TRANSCRIPT, phone: '+639170000000' }, spy),
    );

    expect(block.split('\n')[0]).toBe('For: Unclear');
    expect(block).toContain('Who: Ramon');
  });
});
