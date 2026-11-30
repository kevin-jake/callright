#!/usr/bin/env bash
# Checks the oFono HFP call-control path the agent uses (services/phone/call-control.ts).
# Run it with the phone paired and connected; call it again while the phone is ringing.
set -uo pipefail

# The NixOS module installs the unit but does not enable it, and ofono ships no D-Bus
# activation file, so nothing starts ofonod by itself. It must be up BEFORE wireplumber,
# which otherwise logs "Failed to start HFP/HSP backend ofono" and never retries.
echo "== ofonod =="
if [ "$(systemctl is-active ofono)" != "active" ]; then
  echo "  not running. Start it, then restart wireplumber so it picks up the backend:"
  echo "    sudo systemctl start ofono && systemctl --user restart wireplumber"
  exit 1
fi
echo "  active"

echo "== modems (want one /hfp/... with org.ofono.VoiceCallManager) =="
busctl --system --json=short call org.ofono / org.ofono.Manager GetModems 2>&1

modem=$(busctl --system --json=short call org.ofono / org.ofono.Manager GetModems 2>/dev/null \
  | grep -o '"/hfp[^"]*"' | head -1 | tr -d '"')
if [ -z "$modem" ]; then
  echo "  no HFP modem. Is bluez5.hfphsp-backend = \"ofono\"? The native backend keeps the SLC."
  exit 1
fi

echo "== calls on $modem (State=incoming while ringing) =="
busctl --system --json=short call org.ofono "$modem" org.ofono.VoiceCallManager GetCalls 2>&1

echo
echo "To answer the ringing call by hand:"
echo "  busctl --system call org.ofono $modem/voicecall01 org.ofono.VoiceCall Answer"
echo "To hang up:"
echo "  busctl --system call org.ofono $modem org.ofono.VoiceCallManager HangupAll"
