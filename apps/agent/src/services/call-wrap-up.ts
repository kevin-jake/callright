// A long call gets a spoken wrap-up before the line closes, not a silent cut: the owner asked for
// ten minutes, and the agent cannot time itself -- a live model has no clock, so the runtime tells
// it when. The hard MAX_CALL_DURATION_MIN cap stays behind this as the backstop.

export const WRAP_UP_AFTER_MS = 10 * 60_000;
// Long enough for the agent to say its two sentences and for the caller to answer, short enough
// that a caller who keeps talking does not reopen the call indefinitely.
export const WRAP_UP_GRACE_MS = 45_000;

export type WrapUpAction = 'ask' | 'end' | 'none';

/**
 * What the sweep should do about a call this old. `ask` once at the threshold, then `end` after
 * the grace period, so the caller always hears why the line is closing.
 */
export function wrapUpAction(ageMs: number, alreadyAsked: boolean): WrapUpAction {
  if (alreadyAsked) {
    return ageMs >= WRAP_UP_AFTER_MS + WRAP_UP_GRACE_MS ? 'end' : 'none';
  }
  return ageMs >= WRAP_UP_AFTER_MS ? 'ask' : 'none';
}

/** The name off the screening block's "For:" line, when the agent has already logged one. */
export function forPersonFromOutcome(outcome?: string | null): string {
  const line = (outcome ?? '').split('\n').find((entry) => entry.startsWith('For:'));
  const name = line ? line.slice(4).trim() : '';
  return name.toLowerCase() === 'unclear' ? '' : name;
}

export function buildWrapUpInstruction(forPerson?: string): string {
  const who = forPerson?.trim();
  // Only the person the call is actually for. Reciting the whole household at a caller tells them
  // who else lives here, and it is not what they asked about.
  const notes = who
    ? `that you will note everything down for ${who}`
    : 'that you will note everything down for the person they are calling for, naming that person only if they told you who it is';

  return `You have now been on this call for ten minutes. In the caller's language, tell them you have what you need, ${notes}, and that you have to end the call here. Two short sentences. Do not ask anything further and do not wait for them to say goodbye this time.`;
}
