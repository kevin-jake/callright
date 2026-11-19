# Phase 3: Phone runtime and first AI call

## New files: `apps/agent/src/services/phone/`

### `phone-runtime.ts`: `PhoneLineRuntime`
Same handler contract as `AsteriskAriRuntime` (`services/asterisk/ari-runtime.ts`): `onCallPreflight`, `onCallReady`, `onAudioFrame`, `onCallEnded`, plus `start` / `stop` / `getStatusSnapshot`.
- Poll `dumpsys telephony.registry` about every 500 ms with `child_process.execFile('adb', …)`.
- On ringing: run the guards (phase 4) → `onCallPreflight` → `onCallReady`, which opens the Gemini session → only then `keyevent 5`.
- Audio in: spawn `arecord` (raw, 8 kHz, mono), cut the stream into 20 ms frames, pass them through `encodeTwilioMulaw()` (`services/audio.ts`), then call `onAudioFrame`.
- Audio out: transport `sendMulawAudio()` → `decodeTwilioMulaw()` → `aplay` stdin. `clearAudio()` kills and respawns `aplay`, so barge-in drops queued speech.
- When the call state goes back to idle: stop both processes and call `onCallEnded`.
- Add a `// shortcut:` comment: the 8 kHz mulaw hop is kept so the bridge works unchanged. Switch to 16 kHz PCM straight into Gemini if recognition quality needs it.

### `phone-runtime.test.ts`
Vitest, following the pattern of `ari-runtime.test.ts`. Cover parsing `dumpsys` output into state + number, and the guard decision function.

### `services/telephony/providers/phone.ts`
A minimal `TelephonyProviderAdapter` that mirrors `providers/asterisk.ts`: `getProvider()` → `'phone'`, `getStatus()`, `hangupCall()` → `keyevent 6`, `makeCall()` throws "inbound only", webhook methods do nothing.

## Edits
- `services/telephony/types.ts`: add `'phone'` to `TelephonyProviderName`.
- `config.ts` (~line 280): accept `TELEPHONY_PROVIDER=phone`. Add `phone` settings (ALSA device, owner number, daily cap).
- `services/telephony.ts`: add `case 'phone'` to `createTelephonyProvider()`.
- `index.ts` (~line 1271): move the handler object passed to `AsteriskAriRuntime` into a const, and build `PhoneLineRuntime` with it when the provider is `phone`. Use the existing `LiveAudioTransport` interface (line 98) for `CallReadyPayload.transport`. Start and stop it next to `asteriskRuntime?.start()` / `.stop()`.
- `index.ts` `startGeminiConversation()` inbound instruction (~line 837): greet in the caller's language, Taglish by default.
- `services/gemini-live.ts` (~line 66): remove `languageCode` from `speechConfig`. Live native-audio models pick the language themselves.
- `services/agent-profile.ts` (~line 155): replace "Start in clear spoken English…" with "Reply in the language the caller uses: Tagalog, Taglish or English."

## Env (`apps/agent/.env`)
```
TELEPHONY_PROVIDER=phone
DEPLOYMENT_MODE=self_hosted
ALLOW_PRODUCTION_SELF_HOSTED=true
GEMINI_API_KEY=...
GEMINI_LIVE_MODEL=gemini-3.1-flash-live-preview
MAX_CALL_DURATION_MIN=5
```

## Pass
- One real call is answered and held in Taglish, and the transcript shows in the agent log.
- Barge-in stops the agent's speech.
- Hanging up ends the session and writes a call record.
- `npm run test` (including `phone-runtime.test.ts`) and `npm run build` pass.
