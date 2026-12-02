import { config } from '../config';
import type { TranscriptLine } from '../types';

// When the agent forgets to call log_call_screening, the owner still needs the same short block.
// Call.summary cannot supply it: deriveSummary() joins the entire transcript, and pushing that
// to Telegram sent a wall of text instead of a summary.

const TIMEOUT_MS = 10_000;

function compact(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function buildOwnerBlock(fields: {
  who: string;
  what: string;
  when: string;
  phone: string;
}): string {
  return [
    `Who: ${fields.who || 'Unknown caller'}`,
    `What: ${fields.what || 'Not clear from the call'}`,
    `When: ${fields.when || 'Not given'}`,
    `Contact Number: ${fields.phone || 'Unknown'}`,
  ].join('\n');
}

/** First thing the caller said, capped -- the honest answer when the model is unavailable. */
function firstCallerLine(transcript: TranscriptLine[]): string {
  const line = transcript.find((entry) => entry.speaker === 'human');
  return line ? compact(line.text).slice(0, 160) : '';
}

/**
 * One short Who/What/When/Contact block for a call the agent never logged. Never rejects and
 * never returns a transcript dump: on any failure it falls back to the caller's opening line.
 */
export async function summarizeCallForOwner(
  params: { transcript: TranscriptLine[]; phone: string; contactName?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const { transcript, phone } = params;
  const fallback = () =>
    buildOwnerBlock({
      who: params.contactName && params.contactName !== phone ? params.contactName : phone,
      what: firstCallerLine(transcript) || 'No conversation captured',
      when: '',
      phone,
    });

  if (!transcript.some((line) => line.speaker === 'human') || !config.gemini.apiKey) {
    return fallback();
  }

  const conversation = transcript
    .map((line) => `${line.speaker === 'agent' ? 'Assistant' : 'Caller'}: ${compact(line.text)}`)
    .join('\n')
    .slice(0, 6_000);

  try {
    const response = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${config.gemini.model}:generateContent?key=${config.gemini.apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `A phone assistant took this call. Summarize it for the owner in exactly four lines, no markdown, no extra words:
Who: <caller name and company, or the number if unknown>
What: <why they called, one short line>
When: <any callback time the caller agreed to, otherwise "Not given">
Contact Number: <the number they gave, otherwise ${phone}>

The transcription is imperfect, so do not invent anything it does not support.

Transcript:
${conversation}`,
                },
              ],
            },
          ],
          generationConfig: { temperature: 0.2, maxOutputTokens: 200 },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );

    if (!response.ok) {
      console.error(`[CallSummary] generateContent failed: ${response.status}`);
      return fallback();
    }

    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('').trim();
    // Only the four lines we asked for; anything else is a model that ignored the format.
    if (!text || !/^Who:/m.test(text)) {
      return fallback();
    }

    return text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^(Who|What|When|Contact Number):/.test(line))
      .slice(0, 4)
      .join('\n');
  } catch (error) {
    console.error(
      '[CallSummary] generateContent failed:',
      error instanceof Error ? error.message : error,
    );
    return fallback();
  }
}
