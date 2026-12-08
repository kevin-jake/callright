import { config } from '../config';

// An answered call the agent cannot talk on is the worst outcome: the caller hears nothing and
// the carrier never forwards, because from its side the call was picked up. That is exactly what
// an invalidated GEMINI_API_KEY did for two days -- the live socket opened, Google closed it
// without a word, and five callers got 30 seconds of silence.
//
// So the key is verified, not merely present, and the verdict gates answering. Checked
// repeatedly rather than once: the key here broke while the process was already running, so a
// startup-only check would have passed and changed nothing.

const CHECK_TIMEOUT_MS = 10_000;
export const CHECK_INTERVAL_MS = 10 * 60_000;

export type GeminiHealth =
  | { ok: true; checkedAt: number }
  | { ok: false; checkedAt: number; reason: string };

/** Turns the API's answer into something worth putting in a Telegram alert. */
export function describeCredentialFailure(status: number, liveModel: string): string {
  if (status === 401 || status === 403) {
    return `the Gemini API key was rejected (HTTP ${status}); it looks rotated, revoked, or of the wrong type`;
  }
  if (status === 404) {
    return `the live model ${liveModel} is not available to this key (HTTP 404); it may have been retired`;
  }
  if (status === 429) {
    return 'the Gemini API key is out of quota (HTTP 429)';
  }
  return `the Gemini API answered HTTP ${status}`;
}

/**
 * Asks whether this key can actually open a live session, by fetching the live model it would
 * use. Never throws: a failure to check is itself a failure, because a call answered now would
 * be silent.
 */
export async function checkGeminiCredentials(fetchImpl: typeof fetch = fetch): Promise<GeminiHealth> {
  const checkedAt = Date.now();
  const liveModel = config.gemini.liveModel;

  if (!config.gemini.apiKey) {
    return { ok: false, checkedAt, reason: 'GEMINI_API_KEY is not set' };
  }

  try {
    const response = await fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${liveModel}?key=${config.gemini.apiKey}`,
      { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) },
    );

    if (!response.ok) {
      return { ok: false, checkedAt, reason: describeCredentialFailure(response.status, liveModel) };
    }
    return { ok: true, checkedAt };
  } catch (error) {
    // Unreachable is not the same as rejected, but the consequence is: no live session either
    // way, so the line should forward rather than answer into silence.
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, checkedAt, reason: `the Gemini API could not be reached: ${message}` };
  }
}

let current: GeminiHealth | null = null;

/** Null until the first check finishes, which the caller should read as "assume fine". */
export function getGeminiHealth(): GeminiHealth | null {
  return current;
}

/** True only when a check has run and failed -- an unknown verdict never blocks a call. */
export function shouldLeaveCallsToForwarding(health = current): boolean {
  return health?.ok === false;
}

export async function refreshGeminiHealth(
  onChange?: (health: GeminiHealth, previous: GeminiHealth | null) => void,
  fetchImpl: typeof fetch = fetch,
): Promise<GeminiHealth> {
  const previous = current;
  const health = await checkGeminiCredentials(fetchImpl);
  current = health;

  if (previous?.ok !== health.ok) {
    onChange?.(health, previous);
  }
  return health;
}

/** Re-checks on a timer; unref'd so it never holds the process open on its own. */
export function startGeminiHealthWatch(
  onChange?: (health: GeminiHealth, previous: GeminiHealth | null) => void,
): NodeJS.Timeout {
  return setInterval(() => {
    void refreshGeminiHealth(onChange).catch((error) => {
      console.error('[Gemini] health check failed:', error);
    });
  }, CHECK_INTERVAL_MS).unref();
}
