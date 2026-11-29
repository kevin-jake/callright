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
| Ring state + number | `adb shell dumpsys telephony.registry`, read the first `mCallState=` and `mCallIncomingNumber=` | `1` while ringing, with the number in local format (`09…`). **The number goes blank after answering**, so save it while ringing. Dual-SIM: one block per slot, and the call can be in **any** block (on the Y9 Prime it was the second), so take the busiest slot. |
| Answer | `adb shell input keyevent 5` | `mCallState=2` within 2 s. "Disable permission monitoring" wasn't needed |
| Hang up | `adb shell input keyevent 6` | `mCallState=0` within 2 s |
| SMS (Android 13) | `adb shell service call isms 5 i32 <subId> s16 "com.android.shell" i32 -1 s16 "<number>" i32 -1 s16 "<text>" i32 0 i32 0 i32 1 i64 0` | Returns `Parcel(00000000 …)`, also during a call. `<subId>` from `dumpsys isub` → `defaultSmsSubId` (1 here). Both texts were delivered, and the mid-call one arrived during the call, so there's no need to hold SMS until the call ends |

Argument layout for `sendTextForSubscriber`: subId, callingPackage, attributionTag (null = `i32 -1`), destination, SMSC (null), text, sentIntent (null = `i32 0`), deliveryIntent (null), persist (`i32 1`), messageId (`i64 0`).

### 1.3 on a second stand-in (2026-11-21)
Phone: Huawei Y9 Prime 2019 (STK-L22), Android 10 (SDK 29), EMUI 12 `10.0.0.270(C636E4R6P1)`, dual SIM: slot 0 GOMO (subId 6, default voice/SMS), slot 1 TM (subId 3), both Globe LTE, `mVopsSupport=2`.

| Action | Result |
|---|---|
| Ring state + number | `mCallState=1` with the number while ringing. The call came in on **slot 1 (second block)**, not the default SIM. The number goes blank after answering, same as on the OnePlus |
| Answer (`keyevent 5`) | `mCallState=2` within 1 s. No EMUI setting needed |
| Hang up (`keyevent 6`) | `mCallState=0` within 1 s |
| SMS | _Skipped._ Android 10 has no attributionTag argument and probably a different transaction code (not 5). Re-test before relying on SMS on Android ≤ 10 |

Consequence for phase 4: send the SMS reply from the SIM that rang (map Phone Id/slot → subId through `dumpsys isub` `simSlotIndex`), not always `defaultSmsSubId`.

### 1.1 Taglish
PASS (2026-11-19): tested in Google AI Studio with `gemini-3.1-flash-live-preview` and approved by the owner.

### 1.2 VoLTE on the A31
_(pending: needs the A31)_

### "A31" turned out to be an OPPO A33m (2026-11-29): rejected
The phone delivered as the A31 reports `OPPO A33m`. It runs a **modified ROM**: a `dev-keys` build made by `root@ubuntu-121-102` in Nov 2016, Android 5.1.1 with the version field edited to read 7.1, and security patch 2015-10-01. Facebook and WhatsApp were added to `/system/app` from mirror-site APKs (2020-01-16). Bundled extras: `com.aryan.nplatlogo`, `com.cleanmaster.sdk`, `com.oupeng.max.sdk`, `com.baidu.map.location`.
- Clean: no device admins, accessibility services, VPN/proxy, `su` or listening ports. SELinux enforcing.
- Wi-Fi traffic: 1.7 MB sent, mostly to Google. Small plain-HTTP pings from OPPO romupdate, OPPO analytics (`106.3.16.110`, `106.3.18.58:10010`), OPPO Weather and Baidu location.
- `pm disable-user` is refused on Android 5.1 (shell uid 2000). Disabling apps has to be done in Settings.
- Verdict: not used as the line (untrusted system image, no security updates, VoLTE unlikely). **Switched to the OnePlus Nord 5G** (1.3 already passed above).
