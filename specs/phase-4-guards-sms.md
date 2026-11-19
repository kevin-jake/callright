# Phase 4: Guards, SMS, forwarding

- **Blocked numbers:** before answering, reuse `ToolService.checkBlocked()` (`services/tools.ts:780`). If the number is blocked, send `keyevent 6`.
- **Daily cap:** add up `Call.duration` for calls whose `startedAt` is today. At or over `PHONE_DAILY_MINUTES_CAP` (default 60), the runtime does not answer, so the call falls through to forwarding.
- **Call cap:** the existing timer in `index.ts` (~line 1653) with `MAX_CALL_DURATION_MIN=5`. No code.
- **SMS:** in `services/tools.ts`, `sendSMS()` uses the `adb` send from phase 1 when the provider is `phone` (keep the Twilio branch until phase 6). `notify()` also texts `OWNER_NOTIFY_NUMBER` for `callback_request`. If phase 1 showed that SMS fails during a call, hold the message in memory and send it when the call ends.
- **Forwarding:** in the A31 call settings, forward to the owner's mobile when unanswered, unreachable or busy. No code.

## Pass
- A blocked number is rejected.
- With the cap set to 0, the phone keeps ringing and the call forwards.
- A callback request sends an SMS to the owner's phone.
