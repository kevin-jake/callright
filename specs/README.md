# Phone line specs

Goal: answer one Philippine mobile number with an AI receptionist, with no Twilio/Plivo or cloud telephony. Inbound only, one call at a time. Callers speak Tagalog, Taglish or English.

Base: `voice-agent-oss` (Node agent + Next.js dashboard, Gemini Live), MIT (AUTMA LLC); keep `LICENSE`.
Hardware: Oppo A31 (2020, Android 9 / ColorOS 6.1) as the modem (VoLTE), a USB sound card, and a Raspberry Pi 4/5 with 4 GB+. Backup phone: vivo Y93.

Why a phone and not a GSM module: ESP32 + GSM modules are 2G, and PH 2G/3G shuts down at the end of 2026, which leaves VoLTE only.

## Decisions

| Area | Decision |
|---|---|
| Brain | Gemini 3.x Live in the cloud (`gemini-3.1-flash-live-preview` lists Filipino) |
| Call hardware | Oppo A31: audio through the 3.5 mm jack to a USB sound card; `adb` over USB to detect rings, answer, hang up and send SMS |
| Telephony software | No Asterisk. One new "phone line" runtime in the agent |
| Host | Dedicated Raspberry Pi 4/5, 4 GB+ |
| Dashboard | Kept, single user, LAN/VPN only, no Clerk, shares one SQLite file with the agent |
| Scope | Q&A from knowledge docs and taking messages now. Appointment booking later (code stays, tools off) |
| Unhandled calls | Take a message and SMS the owner from the same phone. No live transfer |
| AI disclosure | Not volunteered. Admitted if a caller sincerely asks |
| Box can't answer | Carrier call forwarding to the owner's mobile. The agent answers only after the Gemini session is open |
| Spend guards | Reject blocked numbers, 5 min call cap, daily minutes cap (default 60) |
| Order | Free gates → audio loop → first AI call → guards/SMS → dashboard → strip last |

## Phases

| # | Spec | Needs |
|---|---|---|
| 0 | [Repository](phase-0-repository.md) | done |
| 1 | [Free gates](phase-1-free-gates.md) | laptop + A31, nothing to buy |
| 2 | [Audio loop](phase-2-audio-loop.md) | USB sound card, splitter, cables |
| 3 | [Phone runtime and first AI call](phase-3-phone-runtime.md) | phases 1–2 pass |
| 4 | [Guards, SMS, forwarding](phase-4-guards-sms.md) | phase 3 |
| 5 | [Dashboard](phase-5-dashboard.md) | phase 3 |
| 6 | [Deploy on the Pi, then strip](phase-6-deploy-strip.md) | phases 4–5 |

Each phase must pass `npm run test` and `npm run build` before the next one starts.

## Open risks

- Taglish quality over 8 kHz phone audio is unproven until phases 1 and 3.
- A31 VoLTE is not confirmed on the Globe/Smart lists (one PH spec page says "with VoLTE"). Phase 1.2 settles it. The carrier and model number (CPH2015/CPH2031) are not known yet.
- Callers are transcribed and their audio goes to Google without telling them. The consent question under PH law is a risk the owner accepts.
- An old phone left charging around the clock can swell its battery. Inspect it from time to time.
- Gemini Live pricing was not checked. The daily cap limits minutes, not pesos.
