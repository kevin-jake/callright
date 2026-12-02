import { config } from '../config';

// Owner notifications go to Telegram, not SMS: the phone line reaches the owner over Bluetooth
// HFP, which carries calls but not messages (no org.ofono.MessageManager), and the adb SMS
// alternative would put the USB cable back. See specs/phase-4-guards-sms.md.

// A live call measured 0.6 s to api.telegram.org when healthy, then lost a screening push to a
// 5 s timeout while audio was streaming. The ceiling is generous and one retry follows, because
// the owner's audit line has no other delivery path -- only the Notification row survives.
const TIMEOUT_MS = 15_000;
const ATTEMPTS = 2;
const RETRY_DELAY_MS = 1000;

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

    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      if (attempt > 1) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      }

      try {
        const response = await fetchImpl(
          `https://api.telegram.org/bot${config.telegram.botToken}/sendMessage`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: config.telegram.chatId,
              text,
              // Plain text: call details carry names and numbers that would break Markdown
              // parsing and get the message rejected rather than merely mis-rendered.
              disable_web_page_preview: true,
            }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
          },
        );

        if (response.ok) {
          return true;
        }

        const body = await response.text().catch(() => '');
        console.error(
          `[Telegram] sendMessage failed (attempt ${attempt}/${ATTEMPTS}): ${response.status} ${body.slice(0, 200)}`,
        );
        // 4xx is a bad token, chat id, or message: retrying sends the same request for the same
        // answer. Only server-side and network failures are worth a second attempt.
        if (response.status < 500) {
          return false;
        }
      } catch (error) {
        console.error(
          `[Telegram] sendMessage failed (attempt ${attempt}/${ATTEMPTS}):`,
          error instanceof Error ? error.message : error,
        );
      }
    }

    return false;
  } catch (error) {
    console.error('[Telegram] sendMessage failed:', error instanceof Error ? error.message : error);
    return false;
  }
}
