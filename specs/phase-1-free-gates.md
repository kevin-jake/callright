# Phase 1: Free gates

Laptop and A31 only. No purchases and no code. **If either gate fails, stop and rethink.**

## 1.1 Taglish
Spend ten minutes in Google AI Studio with `gemini-3.1-flash-live-preview`, speaking Taglish.
- Pass: it understands and answers in kind.

## 1.2 VoLTE on the A31
Turn on the VoLTE toggle in SIM settings, then call the phone.
- Pass: the status bar stays on 4G (or shows HD/VoLTE) for the whole call.
- Fail: it drops to 3G/H+. That stops working after 31 Dec 2026.
- Also write down the carrier and the model number (CPH2015/CPH2031).

## 1.3 `adb` on the A31
Turn on USB debugging and authorise the laptop's key.

| Action | Command to try |
|---|---|
| Ring state and caller number | `adb shell dumpsys telephony.registry` → `mCallState` (0 idle, 1 ringing, 2 off-hook), `mCallIncomingNumber` |
| Answer | `adb shell input keyevent 5` |
| Hang up | `adb shell input keyevent 6` |
| SMS | `adb shell service call isms …` first (the transaction code depends on the Android build). If it fails, fall back to the `am start -a android.intent.action.SENDTO … --ez exit_on_sent true` intent. Also try it during a call. |

ColorOS may block `input keyevent` until Developer options → "Disable permission monitoring" is on (not checked on 6.1).

## 1.4 Record
Write the exact commands that worked into this file, under "Results". ColorOS may behave differently from stock Android 9.

## Fallback
If the phone fails: SIM7600G-H USB modem + Asterisk `chan_quectel`, using the repo's existing Asterisk path.

## Results
_(fill in)_
