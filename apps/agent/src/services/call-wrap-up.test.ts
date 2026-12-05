import { describe, expect, it } from 'vitest';
import {
  buildWrapUpInstruction,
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
  it('names everyone the notes are for', () => {
    expect(buildWrapUpInstruction(['Kevin Jake', 'Sheena'])).toContain('Kevin Jake and Sheena');
  });

  it('holds up with one person, or none configured', () => {
    expect(buildWrapUpInstruction(['Kevin Jake'])).toContain('for Kevin Jake');
    expect(buildWrapUpInstruction([])).toContain('the household');
  });
});
