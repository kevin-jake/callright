# Phone line specs

Goal: answer one Philippine mobile number with an AI receptionist, with no Twilio/Plivo or cloud telephony. Inbound only, one call at a time. Callers speak Tagalog, Taglish or English.

Base: `voice-agent-oss` (Node agent + Next.js dashboard, Gemini Live), MIT (AUTMA LLC); keep `LICENSE`.
Hardware: OnePlus Nord 5G (`DN2103`, Android 13) as the modem (VoLTE confirmed on GOMO), call audio **and call control** over **Bluetooth HFP** — no USB cable. Host is currently `agentbox` (Acer TravelMate, Intel AX201); a Raspberry Pi 4/5 with 4 GB+ is still the deploy target for phase 6. The Oppo A31 and the USB sound card were dropped: see phase 1 and phase 2 results.

Why a phone and not a GSM module: ESP32 + GSM modules are 2G, and PH 2G/3G shuts down at the end of 2026, which leaves VoLTE only.

## Decisions

| Area | Decision |
|---|---|
| Brain | Gemini 3.x Live in the cloud (`gemini-3.1-flash-live-preview` lists Filipino) |
| Call hardware | OnePlus Nord 5G: call audio **and** call control over Bluetooth HFP, via oFono (host is the `hfp_hf` unit). No USB. SMS has no HFP equivalent, so the owner is notified over Telegram: see phase 4 |
| Telephony software | No Asterisk. One new "phone line" runtime in the agent |
| Host | Raspberry Pi 4/5, 4 GB+ is the target. Built and tested on `agentbox` directly (not in a container) |
| Dashboard | Kept, single user, LAN/VPN only, no Clerk, shares one SQLite file with the agent |
| Scope | Q&A from knowledge docs, taking messages, and appointment booking. No calendar integration: the `Appointment` row is the record and the owner gets the whole booking on Telegram |
| Unhandled calls | Take a message and notify the owner on Telegram. No live transfer |
| AI disclosure | Not volunteered. Admitted if a caller sincerely asks |
| Box can't answer | Carrier call forwarding to the owner's mobile. The agent answers only after the Gemini session is open |
| Spend guards | Reject blocked numbers, 5 min call cap, daily minutes cap (default 60) |
| Order | Free gates → audio loop → first AI call → guards/notifications → dashboard → strip last |

## Phases

| # | Spec | Needs |
|---|---|---|
| 0 | [Repository](phase-0-repository.md) | done |
| 1 | [Free gates](phase-1-free-gates.md) | done |
| 2 | [Audio loop](phase-2-audio-loop.md) | done, over Bluetooth: nothing bought |
| 3 | [Phone runtime and first AI call](phase-3-phone-runtime.md) | done, first live AI call passed; call control moved to HFP, USB cable gone |
| 4 | [Guards, owner notifications, forwarding](phase-4-guards-sms.md) | done, all four guards verified on the live line 2026-12-01 |
| 5 | [Dashboard](phase-5-dashboard.md) | phase 3 |
| 6 | [Deploy on the Pi, then strip](phase-6-deploy-strip.md) | phases 4–5 |

Each phase must pass `npm run test` and `npm run build` before the next one starts.

## Open risks

- ~~Taglish quality over 8 kHz~~ **resolved**: good enough on the first live call over CVSD 8 kHz. mSBC 16 kHz is available if it ever disappoints. See phase 3 results.
- ~~A31 VoLTE unconfirmed~~ **resolved**: the Nord 5G registers VoLTE on GOMO (`availableServices=[VOICE,SMS,VIDEO]`, `mVopsSupport=3`). See phase 2 results.
- ~~SMS has no HFP path, so phase 4's adb SMS plan would put the USB cable back~~ **resolved** for owner notifications: they go to a Telegram bot instead. Caller-facing `sendSMS()` is still Twilio-or-simulated on the phone line. See phase 4.
- Callers are transcribed and their audio goes to Google without telling them. The consent question under PH law is a risk the owner accepts.
- An old phone left charging around the clock can swell its battery. Inspect it from time to time.
- Gemini Live pricing was not checked. The daily cap limits minutes, not pesos.
