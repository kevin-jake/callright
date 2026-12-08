import { beforeEach, describe, expect, it } from 'vitest';
import { config } from '../config';
import {
  checkGeminiCredentials,
  describeCredentialFailure,
  refreshGeminiHealth,
  shouldLeaveCallsToForwarding,
} from './gemini-health';

function respondWith(status: number): typeof fetch {
  return (async () => new Response(status === 200 ? '{}' : 'nope', { status })) as unknown as typeof fetch;
}

const original = { apiKey: config.gemini.apiKey, liveModel: config.gemini.liveModel };

beforeEach(() => {
  config.gemini.apiKey = 'test-key';
  config.gemini.liveModel = original.liveModel;
});

describe('checkGeminiCredentials', () => {
  it('passes when the live model answers', async () => {
    await expect(checkGeminiCredentials(respondWith(200))).resolves.toMatchObject({ ok: true });
  });

  // The failure that silenced five live calls.
  it('fails on a rejected key', async () => {
    const health = await checkGeminiCredentials(respondWith(401));
    expect(health.ok).toBe(false);
    expect((health as { reason: string }).reason).toContain('rejected');
  });

  it('fails on a retired live model', async () => {
    const health = await checkGeminiCredentials(respondWith(404));
    expect((health as { reason: string }).reason).toContain('not available to this key');
  });

  it('fails closed when the API cannot be reached', async () => {
    const throwing = (async () => {
      throw new Error('ENOTFOUND');
    }) as unknown as typeof fetch;

    const health = await checkGeminiCredentials(throwing);
    expect(health.ok).toBe(false);
    expect((health as { reason: string }).reason).toContain('could not be reached');
  });

  it('fails without a key, without calling the API', async () => {
    config.gemini.apiKey = '';
    let called = false;
    const spy = (async () => {
      called = true;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;

    const health = await checkGeminiCredentials(spy);
    expect(health).toMatchObject({ ok: false, reason: 'GEMINI_API_KEY is not set' });
    expect(called).toBe(false);
  });
});

describe('shouldLeaveCallsToForwarding', () => {
  it('only diverts calls on a known failure, never on an unknown verdict', () => {
    expect(shouldLeaveCallsToForwarding(null)).toBe(false);
    expect(shouldLeaveCallsToForwarding({ ok: true, checkedAt: 0 })).toBe(false);
    expect(shouldLeaveCallsToForwarding({ ok: false, checkedAt: 0, reason: 'x' })).toBe(true);
  });
});

describe('refreshGeminiHealth', () => {
  it('reports only transitions, so the owner gets one alert per outage', async () => {
    const changes: boolean[] = [];
    const onChange = (health: { ok: boolean }) => changes.push(health.ok);

    await refreshGeminiHealth(onChange, respondWith(401));
    await refreshGeminiHealth(onChange, respondWith(401));
    await refreshGeminiHealth(onChange, respondWith(200));
    await refreshGeminiHealth(onChange, respondWith(200));

    expect(changes).toEqual([false, true]);
  });
});
