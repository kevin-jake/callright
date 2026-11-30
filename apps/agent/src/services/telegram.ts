import { config } from '../config';

// Owner notifications go to Telegram, not SMS: the phone line reaches the owner over Bluetooth
// HFP, which carries calls but not messages (no org.ofono.MessageManager), and the adb SMS
// alternative would put the USB cable back. See specs/phase-4-guards-sms.md.

const TIMEOUT_MS = 5000;

export function isTelegramConfigured(): boolean {
  return Boolean(config.telegram?.botToken && config.telegram?.chatId);
}

/**
 * Best-effort push. The Notification row is the durable record, so a Telegram failure is logged
 * and swallowed rather than failing the tool call that triggered it.
 *
 * This must never reject: notify() calls it with `void`, so a rejection would surface as an
 * unhandled rejection rather than a failed tool call. Everything stays inside the try.
 */
export async function sendTelegramMessage(
  text: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    if (!isTelegramConfigured()) {
      return false;
    }

    const response = await fetchImpl(
      `https://api.telegram.org/bot${config.telegram.botToken}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: config.telegram.chatId,
          text,
          // Plain text: call details carry names and numbers that would break Markdown parsing
          // and get the message rejected rather than merely mis-rendered.
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      console.error(`[Telegram] sendMessage failed: ${response.status} ${body.slice(0, 200)}`);
      return false;
    }
    return true;
  } catch (error) {
    console.error('[Telegram] sendMessage failed:', error instanceof Error ? error.message : error);
    return false;
  }
}
