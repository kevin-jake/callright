# Phase 2: Audio loop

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
