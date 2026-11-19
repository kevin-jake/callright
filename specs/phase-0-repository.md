# Phase 0: Repository

Status: DONE 2026-11-19.

- This repo was made from the `phone-line` branch of `~/callright` (upstream `voice-agent-oss` at d34a00a) with fresh history. It is not a fork.
- Upstream is MIT (AUTMA LLC): keep `LICENSE`.
- No remote yet. To publish: `git remote add origin <url> && git push -u origin main`.
- Upstream code we don't need (Twilio, Plivo, Asterisk, billing, Clerk) stays until phase 6. Only remove it after calls work.
