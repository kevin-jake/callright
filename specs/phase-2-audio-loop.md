# Phase 2: Audio loop

> **Change (2026-11-29):** the line phone is now the OnePlus Nord 5G, which has no headset jack, so call audio goes over **Bluetooth HFP**. The laptop or Pi acts as the hands-free unit, PipeWire + BlueZ with role `hfp_hf`. `adb` still detects rings, answers, hangs up and sends SMS over USB, and USB also charges the phone. The code needs no change: point `PHONE_ALSA_DEVICE` at the PipeWire Bluetooth input and output. The sound card wiring below is kept only as a fallback, through a USB-C to 3.5 mm adapter with charging passthrough and wireless `adb`.
>
> Dev setup: the agent runs in the Incus container `personal-ubuntu` on host `agentbox`. Bluetooth (Intel AX201, `hci0`) and PipeWire run **on the host**. The PipeWire socket is passed into the container so `arecord`/`aplay` can reach the Bluetooth nodes.
> Test: pair the Nord, call it, `keyevent 5`, confirm audio routes to Bluetooth, then do steps 2–4 below against the Bluetooth nodes.
> Risk: if Bluetooth drops mid-call, the phone moves audio to its earpiece and the agent goes silent. Phase 3 needs a "no Bluetooth audio within N s → hang up" guard.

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
_(fill in)_
