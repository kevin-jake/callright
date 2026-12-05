import { describe, expect, it } from 'vitest';
import {
  buildWrapUpInstruction,
  forPersonFromOutcome,
  wrapUpAction,
  WRAP_UP_AFTER_MS,
  WRAP_UP_GRACE_MS,
} from './call-wrap-up';

describe('wrapUpAction', () => {
  it('leaves a call under ten minutes alone', () => {
    expect(wrapUpAction(0, false)).toBe('none');
    expect(wrapUpAction(WRAP_UP_AFTER_MS - 1, false)).toBe('none');
  });

  it('asks once at ten minutes, then waits rather than asking again', () => {
    expect(wrapUpAction(WRAP_UP_AFTER_MS, false)).toBe('ask');
    expect(wrapUpAction(WRAP_UP_AFTER_MS, true)).toBe('none');
    expect(wrapUpAction(WRAP_UP_AFTER_MS + WRAP_UP_GRACE_MS - 1, true)).toBe('none');
  });

  it('ends the call once the notice has been given and the grace is up', () => {
    expect(wrapUpAction(WRAP_UP_AFTER_MS + WRAP_UP_GRACE_MS, true)).toBe('end');
  });

  // A call already past the deadline when the notice was never given still gets told why.
  it('asks before ending even when it is found long overdue', () => {
    expect(wrapUpAction(WRAP_UP_AFTER_MS * 3, false)).toBe('ask');
  });
});

describe('buildWrapUpInstruction', () => {
  // A caller hears only the name their call is for; the household is not read out to them.
  it('names only the person the call is for', () => {
    const forSheena = buildWrapUpInstruction('Sheena');
    expect(forSheena).toContain('for Sheena');
    expect(forSheena).not.toContain('Kevin Jake');

    const forKevin = buildWrapUpInstruction('Kevin Jake');
    expect(forKevin).toContain('for Kevin Jake');
    expect(forKevin).not.toContain('Sheena');
  });

  it('names nobody when the call never said who it was for', () => {
    const vague = buildWrapUpInstruction();
    expect(vague).toContain('the person they are calling for');
    expect(vague).not.toContain('Kevin Jake');
    expect(vague).not.toContain('Sheena');
  });
});

describe('forPersonFromOutcome', () => {
  it('reads the name off a logged screening block', () => {
    expect(forPersonFromOutcome('For: Sheena\nWho: BPI agent\nWhat: loan')).toBe('Sheena');
  });

  it('treats an unclear or missing block as nobody', () => {
    expect(forPersonFromOutcome('For: unclear\nWho: robocall')).toBe('');
    expect(forPersonFromOutcome('Who: someone')).toBe('');
    expect(forPersonFromOutcome(null)).toBe('');
    expect(forPersonFromOutcome(undefined)).toBe('');
  });
});
