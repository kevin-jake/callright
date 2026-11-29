# Phase 3: Phone runtime and first AI call

Status (2026-11-30): code done and reworked for the real Bluetooth audio path, build passes, 87/87 tests pass. **Live call still not done**: needs a `GEMINI_API_KEY`. The phase 2 hardware question is settled — no sound card, HFP over Bluetooth.

## Rework after phase 2 (2026-11-30)

Phase 2 found that the audio path is not ALSA, so the parts of the plan below that use `arecord`/`aplay` against `PHONE_ALSA_DEVICE` are superseded. See `specs/phase-2-audio-loop.md` for the measurements.

- **`PHONE_ALSA_DEVICE` is gone**, replaced by optional `PHONE_AUDIO_SOURCE` / `PHONE_AUDIO_SINK`. Empty (the default) means find the nodes by their `bluez_input.` / `bluez_output.` prefix. A static device name cannot work: the nodes exist only while a call is up and their names carry a per-call index.
- **Audio in/out is `pw-cat`, not `arecord`/`aplay`** (`-r`/`-p --raw --target <name> --rate 8000 --channels 1 --format s16 --latency 20ms -`). `--target` must be a node **name**; passing an `object.id` is accepted and silently ignored, falling back to the default device.
- **Node resolution happens after `keyevent 5`**, polling up to 8 s, because SCO opens a beat after the answer. The held greeting is flushed only once the sink is known.
- **The runtime claims the sink.** Wireplumber's hands-free policy links the default source into the HFP uplink, which transmits this box's microphone to the caller; `parseLinksInto` finds those links and drops them before anything is played.
- **A failure after answering hangs up** (`keyevent 6`) instead of leaving the caller in silence. The leave-it-ringing-for-forwarding behaviour still applies to everything before the answer.
- New pure functions with tests: `parseBluezNodeNames`, `parseLinksInto`.
- Host dependency: this needs PipeWire with `bluez5.roles` including `hfp_hf`, declared in `/etc/nixos` on `agentbox` (outside this repo).

Differences from the original plan:
- The greeting audio Gemini produces before the line is up is held and played right after `keyevent 5`, so it isn't lost.
- If the preflight fails, the Gemini key is missing, or the session fails to open, the phone is left ringing so carrier forwarding takes the call. The runtime asks only once per ring.
- Dual-SIM: the parser reads the busiest SIM slot, not always the first block.
- Config added now: `PHONE_ADB_PATH` (on WSL, point it at the Windows `adb.exe`), `PHONE_ADB_SERIAL`, and the audio node overrides above. The owner number and daily cap move to phase 4, where they are used.
- `TelephonyProviderName` is now defined once, in `services/telephony/types.ts`; `config.ts` re-exports it.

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
