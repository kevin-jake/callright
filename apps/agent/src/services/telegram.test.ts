import { describe, expect, it } from 'vitest';
import { config } from '../config';
import { isTelegramConfigured, sendTelegramMessage } from './telegram';

function withConfig<T>(botToken: string, chatId: string, run: () => T): T {
  const original = { ...config.telegram };
  config.telegram.botToken = botToken;
  config.telegram.chatId = chatId;
  try {
    return run();
  } finally {
    Object.assign(config.telegram, original);
  }
}

describe('sendTelegramMessage', () => {
  it('does nothing without both a token and a chat id', async () => {
    let called = false;
    const spy = (async () => {
      called = true;
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch;

    for (const [token, chat] of [['', ''], ['t', ''], ['', 'c']]) {
      expect(await withConfig(token, chat, () => sendTelegramMessage('hi', spy))).toBe(false);
    }
    expect(called).toBe(false);
    expect(withConfig('t', 'c', isTelegramConfigured)).toBe(true);
  });

  it('posts the text to the bot sendMessage endpoint', async () => {
    let url = '';
    let body: Record<string, unknown> = {};
    const spy = (async (target: string, init: RequestInit) => {
      url = target;
      body = JSON.parse(String(init.body));
      return new Response('{"ok":true}', { status: 200 });
    }) as unknown as typeof fetch;

    const sent = await withConfig('123:ABC', '-100777', () => sendTelegramMessage('Callback\n\nJuan', spy));
    expect(sent).toBe(true);
    expect(url).toBe('https://api.telegram.org/bot123:ABC/sendMessage');
    expect(body.chat_id).toBe('-100777');
    expect(body.text).toBe('Callback\n\nJuan');
  });

  // notify() calls this with `void`, so a rejection here would be an unhandled rejection.
  it('resolves false when config is missing entirely', async () => {
    const original = config.telegram;
    (config as { telegram?: unknown }).telegram = undefined;
    try {
      await expect(sendTelegramMessage('hi')).resolves.toBe(false);
    } finally {
      (config as { telegram?: unknown }).telegram = original;
    }
  });

  // A dead bot token or a network blip must not fail the tool call that triggered the notify.
  it('swallows a rejected request and a thrown fetch', async () => {
    const rejecting = (async () => new Response('Unauthorized', { status: 401 })) as unknown as typeof fetch;
    const throwing = (async () => {
      throw new Error('ENOTFOUND');
    }) as unknown as typeof fetch;

    expect(await withConfig('t', 'c', () => sendTelegramMessage('hi', rejecting))).toBe(false);
    expect(await withConfig('t', 'c', () => sendTelegramMessage('hi', throwing))).toBe(false);
  });
});
