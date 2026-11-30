# Phase 4: Guards, owner notifications, forwarding

- **Mid-call audio dropout: done** (2026-12-01). `PhoneLineRuntime.checkAudioFlow` counts polls with no capture bytes and, after `SILENT_POLLS_MAX` (6 polls, ~3 s), hangs up and ends the call with reason `Bluetooth audio stopped mid-call`. It reuses the existing 500 ms poll loop rather than a second timer, and counts polls rather than wall-clock so it is testable without a clock. Why it is needed: the call state still reads off-hook when Bluetooth drops, so nothing else notices a call the caller has already left while the live session keeps billing.
- **Reconnect after a drop: done** (2026-12-01). `PhoneLineRuntime.tryReconnect` runs from the
  `pollState` failure branch: it reads the phone's address from `bluetoothctl devices Paired` (no
  new config — only one phone is ever paired, the same assumption `parseBluezNodeNames` makes) and
  runs `bluetoothctl connect`. Throttled to one attempt per `RECONNECT_EVERY_POLLS` (20 polls,
  ~10 s and then doubling to a `RECONNECT_MAX_POLLS` ceiling of ~5 min), reset the moment
  `pollState` succeeds, and skipped entirely while a call object still exists so the link is never
  renegotiated under a live call. Android usually reconnects on its own; nothing on this side
  retried when it did not.
  **The backoff has a ceiling, not a retry limit.** A hard cap would leave a line permanently dead
  after a phone was merely switched off for an hour, which needs a site visit; backing off to one
  attempt every 5 min stops the log noise and still recovers unattended.
- **Bluetooth link alerts: done** (2026-12-01). `onLinkChanged` is a new `PhoneRuntimeHandlers`
  hook; `index.ts` implements it with `ToolService.notify('phone_link', ...)`, so a drop writes the
  durable `Notification` row and pushes to Telegram through the one existing hook rather than a
  second Telegram call site. `notify()` changed from private to public for this. Fired once per
  outage, on the second reconnect attempt (`LINK_DOWN_ALERT_ATTEMPT`) so a single failed poll does
  not page the owner, with a matching "reconnected" message on recovery -- a drop alert with no
  all-clear is worse than none.
- **Blocked numbers:** before answering, reuse `ToolService.checkBlocked()` (`services/tools.ts:780`). If the number is blocked, send `keyevent 6`.
- **Daily cap:** add up `Call.duration` for calls whose `startedAt` is today. At or over `PHONE_DAILY_MINUTES_CAP` (default 60), the runtime does not answer, so the call falls through to forwarding.
- **Call cap:** the existing timer in `index.ts` (~line 1653) with `MAX_CALL_DURATION_MIN=5`. No code.
- **Owner notifications: Telegram, not SMS.** Superseded the adb SMS plan — see below. **Done:** `notify()` in `services/tools.ts` pushes to a Telegram bot after writing the `Notification` row.
- **Forwarding:** in the A31 call settings, forward to the owner's mobile when unanswered, unreachable or busy. No code.

## Owner notifications over Telegram (2026-11-30)

The original plan sent SMS through adb. That is dropped: the phone line now answers over Bluetooth
HFP with no USB cable (see the phase 3 rework), HFP exposes no `org.ofono.MessageManager`, and
reintroducing adb for SMS alone would put the cable back. A Telegram bot reaches the owner over
whatever network the box already has, costs nothing per message, and works the same once the
agent moves to the Pi or to a cloud deployment.

- **One hook, not a new tool.** Every owner-facing event already funnels through the private
  `notify()`, which writes a `Notification` row. Telegram is pushed from there, so callback
  requests, transfers and the rest are covered with no new call sites and no tool definition.
- **The database row stays the durable record.** Telegram is best effort: `sendTelegramMessage()`
  logs and swallows a bad token, a non-2xx reply or a dead network, and returns `false`.
- **Not awaited.** `notify()` runs inside live tool calls with Gemini waiting on the result, so
  blocking on an HTTP round trip would add latency to the call. The push is fired with `void` and
  carries a 5 s timeout. Because of that the function must never reject — an unhandled rejection
  would be the failure mode instead of a logged line — so its whole body sits inside the `try`.
- **Config:** `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. With either empty the push is skipped
  and only the `Notification` row is written, which is what the existing tests exercise.
- Plain text, not Markdown: call details carry names and numbers that would break Markdown
  parsing and get the message rejected outright rather than merely mis-rendered.

Setup: message `@BotFather` → `/newbot` → copy the token; then message the new bot once and read
the chat id from `https://api.telegram.org/bot<TOKEN>/getUpdates`. A group works too — add the bot
and use the group's negative id.

### Caller-facing SMS is still unsolved

`sendSMS()` is a separate thing: a Gemini tool that texts **the caller** (not the owner), so
Telegram cannot replace it — the caller is not in your Telegram. It keeps its Twilio branch and
its simulation mode, and on the phone line it stays simulated. Options when it matters: buy a
Twilio/Plivo number for outbound text only (the sender will not be the owner's number), or drop
caller-facing SMS and have the agent confirm verbally, which is what it does today.

## Pass
- A blocked number is rejected.
- With the cap set to 0, the phone keeps ringing and the call forwards.
- A callback request reaches the owner on Telegram. ⬜ not yet run against a real bot.
