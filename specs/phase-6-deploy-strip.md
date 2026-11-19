# Phase 6: Deploy on the Pi, then strip

## Deploy
- On the Pi, install `nodejs`, `android-tools-adb` and `alsa-utils`, then authorise the Pi's `adb` key on the A31.
- Add two systemd units modelled on `ops/vps-phase1/systemd/voice-agent.service`, using `scripts/run-agent.sh start` and `scripts/run-web.sh start`.
- Before `npm run build` on the Pi, check `free -m` and keep 1 GB free (the Next.js build is the heavy step). Build the agent and the web app one after the other, not at the same time.

## Strip (only after calls work)
Remove:
- Twilio and Plivo providers and the `twilio` dependency
- `services/asterisk/`
- `ops/vps-phase1/` (copy the systemd unit out first)
- Billing guard, hosted billing, usage signature and media-stream token code
- Web billing pages and Stripe libs
- Clerk pages and the Clerk dependency

`index.ts` imports most of these, so this means editing that file, not only deleting files. Also remove the hosted-only docs (`INDIA-TELEPHONY.md`, `OPEN-SOURCE-REARCHITECTURE.md`, `docs/hosted-pricing.md`, `vercel.json`) if nothing uses them any more.

## Pass
- Pull the Pi's power and plug it back in. Both services come back and the next call is answered.
- With the Pi off, a call forwards to the owner's mobile.
- `npm run test` and `npm run build` pass after the strip.
