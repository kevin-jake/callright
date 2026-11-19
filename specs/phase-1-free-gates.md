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

### 1.3 on a stand-in phone (2026-11-19)
Phone: OnePlus Nord 5G (DN2103), Android 13 (SDK 33), OxygenOS `DN2103_11_F.59`, Globe, LTE, `mVopsSupport=1` (VoLTE). No A31 yet, so **re-check on the A31** (Android 9 / ColorOS 6.1): the `isms` transaction code and argument layout change between Android versions.

Laptop setup: the phone is on Windows USB, so use the Windows `adb.exe` from WSL (`winget install Google.PlatformTools`). WSL's own `adb` can't see USB devices without `usbipd`. On the Pi, use plain `adb`.

| Action | Working command | Observed |
|---|---|---|
| Ring state + number | `adb shell dumpsys telephony.registry`, read the first `mCallState=` and `mCallIncomingNumber=` | `1` while ringing, with the number in local format (`09…`). **The number goes blank after answering**, so save it while ringing. Dual-SIM: one block per slot, the first block is the active SIM. |
| Answer | `adb shell input keyevent 5` | `mCallState=2` within 2 s. "Disable permission monitoring" wasn't needed |
| Hang up | `adb shell input keyevent 6` | `mCallState=0` within 2 s |
| SMS (Android 13) | `adb shell service call isms 5 i32 <subId> s16 "com.android.shell" i32 -1 s16 "<number>" i32 -1 s16 "<text>" i32 0 i32 0 i32 1 i64 0` | Returns `Parcel(00000000 …)`, also during a call. `<subId>` from `dumpsys isub` → `defaultSmsSubId` (1 here). Both texts were delivered, and the mid-call one arrived during the call, so there's no need to hold SMS until the call ends |

Argument layout for `sendTextForSubscriber`: subId, callingPackage, attributionTag (null = `i32 -1`), destination, SMSC (null), text, sentIntent (null = `i32 0`), deliveryIntent (null), persist (`i32 1`), messageId (`i64 0`).

### 1.1 Taglish
PASS (2026-11-19): tested in Google AI Studio with `gemini-3.1-flash-live-preview` and approved by the owner.

### 1.2 VoLTE on the A31
_(pending: needs the A31)_
