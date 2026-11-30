# Phase 2: Audio loop

> **Change (2026-11-29):** the line phone is now the OnePlus Nord 5G, which has no headset jack, so call audio goes over **Bluetooth HFP**. The laptop or Pi acts as the hands-free unit, PipeWire + BlueZ with role `hfp_hf`. `adb` still detects rings, answers, hangs up and sends SMS over USB, and USB also charges the phone. The sound card wiring below is kept only as a fallback, through a USB-C to 3.5 mm adapter with charging passthrough and wireless `adb`.
>
> **Superseded by the Results below (2026-11-30).** Two things in the plan turned out wrong:
> - *"The code needs no change: point `PHONE_ALSA_DEVICE` at the PipeWire Bluetooth input and output."* There is no such device. HFP audio is a pair of PipeWire nodes that exist only during a call, with a per-call index in the name, so the code did change — `PHONE_ALSA_DEVICE` is gone and the runtime resolves node names at answer time.
> - *"The agent runs in the Incus container `personal-ubuntu`, with the PipeWire socket passed in."* It does not. **The agent runs directly on the host `agentbox`**, where the repo, Node, Bluetooth (Intel AX201, `hci0`) and PipeWire all already are; the container has no checkout and no Node. No socket is passed anywhere. Phase 6 should plan on a single host, not host-plus-container.
>
> Test: pair the Nord, call it, `keyevent 5`, confirm audio routes to Bluetooth, then do steps 2–4 below against the Bluetooth nodes.
> Risk: if Bluetooth drops mid-call, the phone moves audio to its earpiece and the agent goes silent. **Implemented in phase 4** (2026-12-01): `PhoneLineRuntime.checkAudioFlow` hangs up after ~3 s with no capture bytes. SCO is constant-bitrate, so a quiet caller still sends frames and no bytes can only mean the link is gone. The dropout guard also runs from the `pollState` failure branch, because oFono vanishing mid-call never reaches the normal state checks, and `tryReconnect` then re-establishes the pairing.

Buy: a USB sound card with mic-in and headphone-out, a CTIA headset splitter, and two 3.5 mm cables.

## Wiring
- Phone headphone-out → sound card mic-in
- Sound card out → phone mic-in

## Test (any Linux box, no AI)
1. Answer a call with `adb shell input keyevent 5`.
2. Capture the caller: `arecord -D plughw:<card> -f S16_LE -r 8000 -c 1 caller.wav`.
3. Play to the caller: `aplay -D plughw:<card> -f S16_LE -r 8000 -c 1 test.wav`.
4. Tune levels with `alsamixer`. The phone's mic input expects a very low level, so start with playback volume near the minimum.

## Pass
Clean speech in both directions. Write down the ALSA card name and the mixer levels here.


## Results

**Pass (2026-11-30, on `agentbox`).** Clean speech both ways over Bluetooth HFP. No sound card and no 3.5 mm wiring: the card was plugged in at first, then removed.

Hardware as tested: OnePlus Nord 5G (`ro.product.model=DN2103`, `OP515BL1`, Android 13 / SDK 33, BT `D0:49:7C:A4:30:7E`) on USB for `adb` and Bluetooth for audio. The host is `agentbox` itself, **not** the `personal-ubuntu` container: the repo, Node and Bluetooth are all on the host, and the container has no checkout. The note above about passing the PipeWire socket into the container is therefore not what was tested.

### Audio path
There is no ALSA card and no mixer level to write down. HFP audio appears as two **dynamic PipeWire nodes that exist only while a call is up**:

| Direction | Node |
|---|---|
| Caller → agent | `bluez_input.D0_49_7C_A4_30_7E.0` |
| Agent → caller | `bluez_output.D0_49_7C_A4_30_7E.1` |

Caller→agent, speaking normally: `rms 0.064–0.097`, **0.0 % clipped**, zero-crossing ~150 Hz on voiced speech. Levels needed no tuning; leave volumes at 1.0. Agent→caller confirmed by ear with a 1 kHz tone.

### Three things that will bite phase 3
1. **Target nodes by name, never by id.** `pw-record` / `pw-play --target` match the node *name* or `object.serial`, not the `object.id` that `pw-cli ls Node` prints. An id fails **silently** and falls back to the default device — which on this box is a built-in mic emitting full-scale noise, so it looks like working-but-clipped call audio. This produced several rounds of false findings.
2. **WirePlumber auto-links the default source into the HFP uplink.** Correct hands-free behaviour, wrong here: the laptop mic was being sent to the caller. The runtime must own the sink exclusively — mute the internal mic and drop any `alsa_input.*:capture_F* -> bluez_output.*:input_F*` links before playing.
3. **The `.0` / `.1` suffixes are per-call dynamic indices.** `PHONE_ALSA_DEVICE` cannot be a static string; resolve node names at call time.

### Codec
Both negotiate. mSBC gives **16 kHz** (`+BCS: 2`, `codec=MSBC`), CVSD gives 8 kHz; SCO reports `read_mtu=96 write_mtu=96` either way. The bidirectional pass above was on CVSD; the one clean mSBC capture was also good. Since the link can carry 16 kHz, phase 3's 8 kHz mulaw hop now means discarding half the band before Gemini ever sees it — revisit that `// shortcut:`.

### Also confirmed here
- Ring detection: `dumpsys telephony.registry` → `mCallState` (1 = ringing, 2 = offhook) and `mCallIncomingNumber`. Dual-SIM does print two blocks (slot 0 GOMO in service, slot 1 `POWER_OFF`), so reading the busiest slot is right.
- Answer: `adb shell input keyevent 5` works. Caller ID also arrives over HFP (`+CLCC: 1,1,4,0,0,"<number>",129`) without adb.
- **VoLTE confirmed** on GOMO: LTE, `availableServices=[VOICE,SMS,VIDEO]` on the CS domain, `mVopsSupport=3`. Closes the phase 1 open risk.

### Not yet durable
The working setup is a **hand-started wireplumber** with a local drop-in (`bluez5.roles = [ hfp_hf hsp_hs a2dp_sink ]`, native backend, `bluez5.codecs = [ cvsd sbc ]`) plus a runtime mic mute and unlink. `wireplumber.service` did not bring HFP up, and the `/etc/nixos` drop-in was not taking effect (it still registered `HFPAG`, i.e. default roles). None of this survives a reboot yet.
