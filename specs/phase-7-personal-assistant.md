# Phase 7 -- personal assistant mode, disclosure, recording, screening

The line is pointed at a private phone for a trial run, so the agent stops answering as a
business front desk and starts answering as the household's assistant. Four changes, all behind existing
config.

## Switching it on

```
AGENT_ROLE=personal_assistant
ASSISTANT_NAME="Casala's Residences"
ASSISTANT_PEOPLE="Kevin Jake, Sheena"
CALL_RECORDING_ENABLED=true
CALL_RECORDING_DIR=./recordings
```

`AGENT_ROLE` already existed and was only ever logged; it now picks the system prompt.
`generic_business_frontdesk` keeps the old receptionist behaviour.

`ASSISTANT_NAME` is the name callers hear ("Hello, this is Casala's Residences AI assistant").
`ASSISTANT_PEOPLE` is everyone this line takes messages for; they are the only personal names the
agent says, and it never impersonates them.

The prompt lives in the database (`AgentConfig.instructions`) and is editable from the dashboard,
so `ensureRuntimeDefaults()` only replaces a stored prompt that still starts with one of the
generated defaults (`AGENT_PROMPT_DEFAULT_PREFIXES`). A prompt edited by hand in the dashboard
survives, and flipping `AGENT_ROLE` on an unedited prompt takes effect on restart.

## 1. AI disclosure

Both prompts now open with "this is an AI assistant", confirm it whenever a caller asks, and the
old "never mention AI" style rule is gone. The connect-time instruction in
`startGeminiConversation()` says the same, inbound and outbound, because the model follows the
turn instruction more reliably than the system prompt for its very first line.

## 2. Recording

`services/recording.ts`: one stereo 8 kHz WAV per call id, caller left, agent right, written to
`CALL_RECORDING_DIR` on hangup. Hooked into `GeminiLiveBridge`, which is the one place both
directions pass through as PCM, so Twilio, Plivo, Asterisk and the Bluetooth phone line are all
covered by the same code.

The agent says the call is recorded in its opening line -- the prompt and
`CALL_RECORDING_ENABLED` have to be switched together, there is no code that enforces it.

Alignment: the caller channel is the clock (SCO is constant bitrate, so it runs at real time even
in silence). Gemini returns a whole utterance faster than real time, so agent audio waits in a
queue and is drained one caller frame at a time -- which is also when the caller actually hears
it, since the transport paces playback the same way. Both channels therefore stay exactly as long
as the call. Anything still queued when the line drops is appended rather than truncated.

Not done: nothing serves these files. They are on disk next to the agent; the dashboard shows the
path as a `call_recorded` action on the call, with no player.

## 3. Who the call is for, and how many questions

Two forwarded numbers ring this one line -- one per person -- and **nothing in HFP reveals which
number the caller dialled**, so there is nothing to detect: the agent works it out from what the
caller says, asks plainly when it is still unclear ("Sino po ang hanap ninyo, Kevin Jake and
Sheena?"), and falls back to the first name in `ASSISTANT_PEOPLE` while logging the call as
unclear. It refers to people by name rather than guessing a pronoun.

`log_call_screening` takes `forPerson` as a required field, and the owner's push leads with it --
whose call it was is the first thing worth knowing when a line is shared:

```
For: Sheena
Who: Steve Rogers from Metrobank
What: Offering a 50,000 loan
When: Not given
Contact Number: +639288489627
```

The fallback summarizer asks the text model for the same five lines and prepends `For: Unclear`
if the model leaves it out, rather than discarding an otherwise good summary.

Question load is capped in the prompt: one question, or two when they belong together (a callback
time and the number for it), and never three. The live transcripts are what prompted it -- the
agent had been asking "May I know who's calling and what this is about? Also, what's the best
number to reach you back?" in a single turn, and callers answered one part and dropped the rest.

## 4. Screening

The order matters: **interview, then decline.** The owners want to know what was pitched, not just
that somebody pitched, so the agent collects the caller's name, company, which person they are
calling for, the terms of the offer and their number -- a question or two per turn -- logs it, and
only then says nobody here is taking offers. Interviewing is explicitly not agreeing: it never
accepts an offer or an appointment and never confirms account, card or ID details.

A recording is exempt. An unbroken monologue with "press 1 for" cannot answer questions, so the
agent logs what it heard, presses nothing, and stops talking -- the 30 s silence window closes the
line. That is what the Union Bank EasyCash robocall did on 2026-12-05.

The agent never says goodbye first. It says its piece and leaves the line open, because ending the
call belongs to the caller; when they do say goodbye it answers warmly and then waits out the
silence window. The one exception is the ten-minute wrap-up below.

### The ten-minute wrap-up

A live model has no clock, so this cannot be a prompt rule alone. `services/call-wrap-up.ts`
decides and the 5 s sweep in index.ts acts: at ten minutes it sends the agent a text instruction
to say it has everything, will note it down, and has to end the call (`call_wrap_up_requested`),
then closes the line 45 s later (`call_auto_ended`). The prompt tells the agent to expect that
cue and to treat it as the only time it ends a call itself. `MAX_CALL_DURATION_MIN` stays behind
it as the hard backstop, so nobody gets cut off mid-sentence by the cap any more.

Bank, lending, card and insurance callers are told now is not a good time and that they may call
another time -- politely, with no details confirmed and nothing agreed. Everyone else is told the
owner will call them back; the agent asks for their availability and number, reads both back, and
only treats it as agreed once the caller says yes.

## 5. Telegram audit, one line per call

`log_call_screening` (tool key `call-screening`) pushes the owner's block through the existing
`ToolService.notify()` path, so it also writes a `Notification` row:

```
Who: BDO Bank agent
What: Bank loan offer promo
When: 12-02-2026 9AM
Contact Number: +63123456789
```

The block is also stored on the call as `outcome`, not `summary`: `deriveSummary()` rewrites
`summary` on every later transcript line and would drop it.

The tool runs **before** the goodbye, never after: saying goodbye ends the call, so a log issued
afterwards is lost. The first live call on the new prompt proved it -- the agent declined a BPI
loan offer and said goodbye in one turn, and `log_call_screening` never ran. Same shape as
a034ad5, and the same fix: spell out the order rather than restate the goal.

A model can always forget a tool call, so `endCall()` sends a fallback push for any call with no
`outcome`. It must not reach for `Call.summary`: `deriveSummary()` joins the whole transcript, and
pushing that sent the owner 573 characters of conversation instead of a summary. `call-summary.ts`
asks the text model (`GEMINI_MODEL`) for the same four lines instead, falling back to the caller's
opening line if that call fails -- never to the transcript. The fallback goes through
`notify()` like every other alert, so it lands in the dashboard too. One message per call either
way.

## Results (2026-12-02, live line)

One real inbound call, 35 s, oFono call control over Bluetooth (no USB attached):

- **Disclosure:** opening line landed verbatim -- "Hello, this is Casala's Residences AI
  assistant. Just so you know, this call is recorded. How may I help you?"
- **Screening:** caller said "this is Cerise from BDO Bank, offering some 50,000 loan"; the agent
  declined the offer, invited them to call another time, and called `log_call_screening` with
  `callerType: bank_or_insurance`. The block reached the `Call.outcome` column and a
  `Notification` row.
- **Recording:** `call-1796180660704-26.wav`, 34 s, **both channels real audio** (caller RMS 1863,
  agent RMS 3734), so the WAV writer and the HFP capture path hold on a real call.
- **Recording drift, fixed:** the second call (61 s) wrote a **72 s** file. Agent audio was
  appended as Gemini produced it, which is faster than real time, so a talkative turn pushed the
  agent channel ahead of the caller's and the two sides drifted apart -- the old utterance-gap
  padding only re-synced at the *start* of a turn, never inside one. Agent audio is now queued and
  drained against the caller clock, so both channels match the call length.
- **Fallback push, verified:** that same call ended before the agent finished collecting details,
  so `log_call_screening` never ran. `endCall()` sent the `not screened` push instead, which is
  exactly the gap it exists for.
- **Name spelling, verified:** the caller said "Sheena" and the transcription heard "It is China";
  the agent spelled it back ("S H E E N A, Sheena?") and the caller corrected it. It later skipped
  the check entirely on a bank caller, though -- the rule sat under "Other rules" while the
  turn-away path said be brief and let them go, and brevity won. Confirming the name is now part
  of the screening flow itself, explicitly including callers being turned away, with a one-line
  repeat-back as the default and letter-by-letter spelling when the household will call back or
  the audio was unclear.
- **Telegram, failed:** `sendMessage` aborted on the 5 s timeout while call audio was streaming,
  even though the host measured 0.6 s to `api.telegram.org` when idle. The push was lost; only the
  `Notification` row survived. Fixed by raising the ceiling to 15 s and retrying once on a network
  failure or 5xx (never on 4xx, which would just repeat a bad token). A dropped push has no other
  delivery path, which is what makes one transient worth a retry.
- **Telegram sent the transcript, fixed:** the unscreened call's fallback push carried the whole
  conversation (573 characters) because it used `Call.summary`. Re-run against that exact
  transcript now yields 116 characters -- "Who: Sheena from Samsung / What: Calling with a job
  offer for Kevin Jake" -- recovered even though the transcription had heard "It is China".
- **Contacts were being renamed, fixed:** `log_call_screening` passed the caller's claimed name
  into `ensureContact()`, which renames an existing contact. A telemarketer saying "this is Cerise
  from BDO Bank" therefore relabelled the record that number belonged to, and the next call from
  it reported the wrong caller. Screening now keeps a saved name (`keepExistingName`) -- but still
  replaces a placeholder one, because `persistCallSession()` creates the contact from the caller
  id before anyone has said who they are, and a first-time caller would otherwise stay a bare
  number in the dashboard for good. `isPlaceholderContactName()` draws that line, and the merge
  script picks its survivor with the same function.
- **The dropped call was not the agent:** both calls ended with oFono reporting the call cleared
  at the handset (`phone_call_ended`). The agent's own hangup paths log distinct reasons
  ("Bluetooth audio stopped mid-call", "Bluetooth audio never came up") and neither appeared, nor
  did the silence watchdog or the duration cap.
- **Duplicate contacts, fixed:** `normalizePhone()` only stripped punctuation, so `09760255475`
  (typed in the dashboard) and `+639760255475` (what oFono reports) were two contacts for one
  person, splitting 13 calls into 11 and 2. See "One stored form for a number" below.
- Still unverified: the dashboard rendering of the new `outcome` block.

## One stored form for a number

`services/phone-number.ts` canonicalizes to E.164 using `PHONE_COUNTRY_CODE` (default `63`):
a leading trunk `0` or a bare country code becomes `+63...`, a `+` number is kept as the caller
gave it, and anything shorter than 9 national digits -- extensions, `911` -- is left exactly as
dialled. An unparseable value is returned as its digits, never empty: a number that cannot be
normalized must still match itself.

`ensureCallSession()` in index.ts canonicalizes the caller id as the call enters, via
`canonicalizeCallerPhone()` (which keeps the `unknown` sentinel for a withheld number). That is
the ingress point: `Call.phone`, the contact row `persistCallSession()` creates, the screening
block and caller history all read from the session. It is not optional -- oFono reported
`+639760255475` on one call and `09760255475` on the next, so a provider format change alone made
the same caller two contacts.

Applied at every other write and lookup too: `normalizePhone()` in tools.ts delegates to it (14 call sites),
`MemoryService.findContactByPhone()` canonicalizes the provider's caller id, and the dashboard
routes that write a phone use `ensurePhone`/`optionalPhone`/`canonicalizePhone` from
`apps/web/src/lib/api.ts`. The web copy is deliberate duplication -- the two apps share a database
but not a package -- and both have tests pinning the same cases.

Rows written before this need one pass of
`src/scripts/merge-duplicate-contacts.ts`, which prints its plan and changes nothing without
`--apply`:

```
cd apps/agent
bash ../../scripts/run-node.sh ./node_modules/tsx/dist/cli.mjs src/scripts/merge-duplicate-contacts.ts
# then the same line with --apply
```

It folds duplicates into the oldest row that has a real name (so the record the owner recognizes
keeps its id), moves memories, calls and appointments across *before* deleting the loser --
`Call.contactId` is `onDelete: SetNull`, so deleting first would silently orphan the history --
and rewrites the old number on calls, appointments and approvals. Run against the live database on
2026-12-02: 4 contacts became 3, "Cerise from BDO Bank" folded into "Kristine Casala", and her
call history went from 11 + 2 to 13 with both memories intact. Backup first; there is no undo.

## The Gemini key is verified, not assumed

`services/gemini-health.ts` fetches the live model and gates answering on the answer. A rejected
key (401), a retired live model (404), exhausted quota (429) and an unreachable API all count as
failures, and all make `onCallScreen` return `ignore` -- the phone keeps ringing so carrier
forwarding takes the call to a human. Failing closed is deliberate: with no live session an
answered call is a silent one, and the caller's carrier never forwards a call that was picked up.

Checked at startup (the banner prints `Gemini key: verified` or `UNUSABLE -- <reason>`) **and
every ten minutes**, because the key that caused this broke while the process was already
running -- a startup-only check would have passed and changed nothing. One Telegram per
transition, not per check.

The incident, 2026-12-06 to 12-08: the key started returning 401 after the last good call, so
five callers were answered and heard nothing for 30 s each. `gemini_live_connected` appears in
every one of those call logs -- it fires when the socket opens, before Google rejects the auth,
which is why the action trail looked healthy. A second fault hid behind it: the pinned text model
`gemini-2.5-flash` had become "no longer available to new users" (404), silently degrading the
fallback summaries, so `GEMINI_MODEL` now defaults to the `gemini-flash-lite-latest` alias.

## Results (2026-12-08, two failures in one evening)

**Silent answered calls -- an invalidated API key.** Five callers were answered and heard nothing
for 30 s each between 12-06 17:39 and 12-08 21:55. `gemini_live_connected` appears in every one of
those call logs because it fires when the socket opens, before Google rejects the auth, so the
action trail looked healthy. A direct probe returned `401 ACCESS_TOKEN_TYPE_UNSUPPORTED`. See "The
Gemini key is verified, not assumed" above for the guard that now catches this.

**`Answer` hanging -- a wedged BlueZ, not oFono.** `org.ofono.VoiceCall Answer` returned
`killed: true, signal: SIGTERM`, meaning oFono never replied and the 10 s `execFile` timeout killed
it; the same state made the HFP audio nodes miss their 8 s window on four earlier calls. The modem
looked perfect throughout (`Powered: True`, `Online: True`, `Handsfree` present) and oFono *did*
see the incoming call. Every reconnect returned `org.bluez.Error.InProgress br-connection-busy`.
What did **not** clear it: `rfkill unblock`, `bluetoothctl power off/on`, stopping the agent to
rule out a race, and `systemctl restart ofono`. What did: **`systemctl restart bluetooth`**. Start
there next time that error appears.

**Mutual gibberish -- a codec change.** Both directions became unintelligible while levels stayed
normal. The measurement that found it: zero-crossing rate on the caller channel had **halved**
(513-652 against 934-1093 on every working call) while the agent channel was untouched -- 16 kHz
audio written as 8 kHz, stretched to half speed. The handset had begun negotiating mSBC wideband
instead of CVSD, so `pw-cat --rate 8000` no longer matched the node, and our 8 kHz playback
reached the caller at double speed. Ruled out first: level (speech RMS 1262, normal) and echo (the
channels are negatively correlated, with 10 s of caller-loud-alone). `PHONE_SCO_RATE` now carries
the link's rate and `phone-runtime.ts` converts at both edges.

Unverified: `PHONE_SCO_RATE=16000` is set from that measurement but has not yet carried a live
call. Re-measure the caller ZCR on the next one -- about 1000 means fixed, about 2000 means the
link was narrowband after all. The handset chooses the codec per call, so if it flaps this needs
detection (read the node's rate from `pw-dump` at answer time) rather than a fixed setting.

## Running it as a service

Phase 6 wanted systemd units; `ops/phone-line/` is the phone line's. It is a **user** unit, not a
system one: the HFP source and sink are PipeWire nodes that exist only in this user's audio
session and oFono is reached over the user's D-Bus, so root cannot see either.

```
cp ops/phone-line/systemd/voice-agent-phone.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now voice-agent-phone.service
sudo loginctl enable-linger omega      # survive logout and start at boot
```

`systemctl --user status voice-agent-phone`, `journalctl --user -u voice-agent-phone -f`,
`systemctl --user restart|stop voice-agent-phone`.

`ops/phone-line/start.sh` derives the repo root from its own path, so the unit needs editing only
if the checkout moves. Three things it does that are easy to get wrong, each learned the hard way
on the first install:

- **`.env` comes from the machine, not the branch.** It is gitignored, so a git worktree has none;
  the first start came up without `GEMINI_API_KEY` and quietly forwarded every call. The script
  prefers the checkout's `.env`, falls back to `~/callright/apps/agent/.env`, and says which it
  used.
- **The line's own settings are forced, not defaulted.** `.env` still carries
  `AGENT_ROLE=generic_business_frontdesk`; letting it win started the service as a receptionist,
  which also rewrote the stored prompt to the front-desk one. The script sets `AGENT_ROLE`,
  `TELEPHONY_PROVIDER`, `PHONE_CALL_CONTROL`, the recording dir and the SQLite path after sourcing
  `.env`. A restart with the right role repairs the stored prompt.
- **`DATABASE_URL` from `.env` is not usable here.** It is relative to the checkout, and a
  worktree has no `dev.db`, so the script points `AGENT_SQLITE_DATABASE_URL` at the dashboard's
  database absolutely.
- `StartLimitBurst` / `StartLimitIntervalSec` belong in `[Unit]`; under `[Service]` this systemd
  silently ignores them.

Verified 2026-12-06: `kill -9` on the main PID brought it back in under 15 s (`NRestarts=1`) with
the line ready again. The service runs from the worktree path, which is fine while the worktree
exists -- **keep it when prompted at session exit**, or re-point `ExecStart` after merging the
branch.

## To verify on the live line

- [ ] Opening line names `ASSISTANT_NAME`, says AI assistant and recorded, in Taglish.
- [ ] A `.wav` lands in `CALL_RECORDING_DIR`, both voices audible, roughly in sync.
- [ ] A loan-offer caller is asked to call another time and still produces a Telegram block with
      the company name.
- [ ] A normal caller is asked for a schedule, hears it read back, and the confirmed time appears
      in the Telegram block.
- [x] A call the agent does not screen still produces exactly one `not screened` push.
- [ ] A recording written after the drift fix is the same length as the call.
