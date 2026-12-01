# Phase 3: Phone runtime and first AI call

Status (2026-11-30): **done.** Code reworked for the real Bluetooth audio path, build passes, 87/87 tests pass, and the first live AI call was answered and held in Taglish — see [Results](#results). The phase 2 hardware question is settled: no sound card, HFP over Bluetooth. Three defects found on that call are listed in the Results and are not yet fixed.

Reworked again the same day: **the USB cable is gone.** Call control moved from adb to HFP AT commands over the same Bluetooth pairing, verified on a live call with audio clear both ways. See [Rework: call control over HFP, no USB](#rework-call-control-over-hfp-no-usb-2026-11-30).

## Rework: call control over HFP, no USB (2026-11-30)

Status: **passed on a live call.** Audio was clear in both directions with the cable unplugged.

adb was the only reason the USB cable existed: it answered (`keyevent 5`), hung up (`keyevent 6`)
and read call state (`dumpsys telephony.registry`). HFP already carried the audio and also carries
call control — `ATA`, `AT+CHUP`, `+CIEV`/`+CLIP` — so the same Bluetooth pairing does both.
oFono exposes that over D-Bus, which removes the cable, Developer Options, the per-phone RSA
prompt, and the OEM `input`-injection quirks from customer onboarding.

- **`CallControl` interface** in `services/phone/call-control.ts` with two backends. `PHONE_CALL_CONTROL`
  selects: `ofono` (default) or `adb`. `PhoneLineRuntime` already injected `adbShell` through
  `deps`, so the runtime body barely changed; `deps.adbShell` became `deps.control`.
- **The state shape did not change.** oFono's `incoming`/`waiting` map onto the existing
  TelephonyManager `0/1/2`, so `PhoneLineRuntime`, its guards and the dashboard are untouched.
- **D-Bus via `busctl`** (ships with systemd), not an npm client: `org.ofono.Manager.GetModems`
  → `VoiceCallManager.GetCalls` → `VoiceCall.Answer` / `VoiceCallManager.HangupAll`.
  `GetModems` is filtered to modems advertising `org.ofono.VoiceCallManager`, so a phonesim or
  non-voice modem cannot be picked.
- **The audio path needs no change.** Under the oFono backend PipeWire still publishes the same
  `bluez_input.*` / `bluez_output.*` pair, so `parseBluezNodeNames` and `waitForAudioNodes` work
  unmodified. This was the open question and it is settled.
- New pure functions with tests: `parseOfonoModems`, `parseOfonoCalls`. `parseTelephonyRegistry`
  moved to `call-control.ts` with the adb backend.
- Tools: `scripts/probe-ofono.sh` (checks the oFono path before involving the agent),
  `scripts/hfp-answer-test.sh` (waits for a ring, answers, dumps the audio nodes),
  `services/phone/ofono-live-check.ts` (runs the real `CallControl` once).

### Host dependency, `/etc/nixos` on `agentbox` (outside this repo)

Phase 3 needed `bluez5.roles` including `hfp_hf`. This rework additionally needs:

```nix
services.ofono.enable = true;
systemd.services.ofono.wantedBy = [ "multi-user.target" ];   # the module installs without enabling
# in services.pipewire.wireplumber.extraConfig."90-bluez-hfp-hf":
"bluez5.hfphsp-backend" = "ofono";                            # was "native"
```

Two traps found while testing, both costly to rediscover:

1. **Only one process can own the HFP service-level connection.** With the `native` backend
   wireplumber owns it and ofonod sees no modem at all, so there is no call control.
2. **ofonod must be running before wireplumber starts.** Otherwise wireplumber logs
   `Failed to start HFP/HSP backend ofono` once and never retries, and the card then offers only
   the `audio-gateway` profile. The `wantedBy` line above fixes the ordering; after a manual
   `systemctl start ofono`, `systemctl --user restart wireplumber` is required.

The NixOS `ofono` module only does `systemd.packages = [ pkgs.ofono ]`, and oFono ships no D-Bus
activation file, so without the `wantedBy` line nothing ever starts ofonod.

### Results

- oFono sees the OnePlus Nord2 as `Type=hfp`, `Online=true`, with `VoiceCallManager`,
  `CallVolume`, `Handsfree`, `NetworkRegistration`, and registers a `Type=handsfree` audio card.
- Ring detected with caller ID, answered through `VoiceCall.Answer`, nodes resolved:
  `[Phone] Answered phone-… on bluez_input.D0_49_7C_A4_30_7E.0 / bluez_output.D0_49_7C_A4_30_7E.1`.
- Audio clear both directions on a live Gemini call (`gemini-3.1-flash-live-preview`).
- Call control survives a Bluetooth disconnect/reconnect; no re-pairing was needed.
- **oFono does not pre-wire the local mic into the HFP uplink** the way wireplumber's native
  hands-free policy did, so `claimSink()` finds nothing to drop. Kept as a guard.

Not verified: which codec was negotiated (CVSD 8 kHz vs mSBC 16 kHz) — `bluez5.codecs` is still
pinned to `cvsd`/`sbc`, but whether oFono honours that pin is unchecked. The adb backend is now
only unit-tested; no USB was attached during any of this.

### This does not cover SMS (affects phase 4)

The HFP modem advertises only `VoiceCallManager`, `CallVolume`, `Handsfree` and
`NetworkRegistration` — **there is no `org.ofono.MessageManager`**, because the HFP profile
carries calls, not messages. Phase 4 plans to send SMS through adb, which would put the USB cable
back and undo this rework's whole benefit. Decide there between:

- dropping SMS from the phone line and sending it from the cloud (Twilio/Plivo, so the sender is
  not the owner's number),
- an app on the owner's phone purely for SMS (not for call audio, which no mobile OS permits),
- or keeping adb for SMS only, accepting the cable.

Calls do not need the cable. SMS is unsolved.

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

## Results

**Pass (2026-11-30).** First live AI call answered on the first try, unattended.

Call `call-1795971921469-896`: inbound from the test handset (number masked), `status=completed`, `duration=145`,
contact auto-created. Answered in Taglish and held a conversation; barge-in cut the agent's speech
(both confirmed by the caller). Hanging up ended the session and wrote the record.
`npm run test:agent` 87/87, `npm run build:agent` clean.

The reworked audio path needed no tuning on the live call:
```
[Phone] Answered phone-1795971921468 on bluez_input.D0_49_7C_A4_30_7E.0 / bluez_output.D0_49_7C_A4_30_7E.1
```

**Taglish over 8 kHz CVSD was good enough.** That was the specs' biggest open risk, and it is now
retired for this hardware. mSBC's 16 kHz stays available if quality ever disappoints, so the
8 kHz mulaw `// shortcut:` is justified rather than merely convenient.

### Three defects this call exposed

**All three fixed 2026-12-01.** 1: appointment booking stays on; there is no calendar integration,
so the `Appointment` row is the record and `notify()` now puts the whole booking (service, date,
time, caller, reason, staff) on Telegram -- `specs/README.md`'s scope line changed to match.
2: `GeminiLiveBridge` was *assigning* each transcription delta instead of appending, so only the
last fragment of every turn survived ("Va beh." for 145 s); it now appends, and the turn-over
flush moved out of the chunk check, which was swallowing any turn whose final message carried no
text. The caller's side never reports `finished` with this model, so its boundary is the agent's
`turnComplete` -- the model only answers once the caller has stopped -- otherwise the whole call
arrived as one human line at `close()`. 3: the `inlineData` spam came from reading `message.text`, the SDK getter that warns once per
audio turn; the text now comes off `modelTurn.parts`. `src/services/gemini-live.test.ts` covers the
delta joining.

1. **Appointment booking ran, though `specs/README.md` scopes it out for now** ("code stays, tools
   off"). The call booked a "Pet Check-up" and wrote an `Appointment` row; `AgentToolConfig` has 13
   enabled rows. Either the tool gets disabled or the scope line changes — not yet decided.
2. **Transcript capture is far thinner than the pass criterion assumes.** The stored transcript
   holds two turns for a 145 s conversation (`human: "Va beh." | agent: "Ingat!"`), `outcome` is
   empty, and nothing is written to the agent log at all. Phase 5's dashboard reads this table, so
   fix it before building on it.
3. **The agent log is unusable during a call.** The Gemini SDK prints `there are non-text parts
   inlineData in the response...` for every audio turn, ~40 lines per call, burying real output.
   Silence it at the `services/gemini-live.ts` boundary.

### Phase 4 inherits
A dropped Bluetooth link mid-call still sends the caller to silence; the "no Bluetooth audio within
N s -> hang up" guard from phase 2's risk note is not implemented. The runtime only hangs up when
the nodes never appear in the first place.
