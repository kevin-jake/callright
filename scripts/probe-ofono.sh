#!/usr/bin/env bash
# Checks the oFono HFP call-control path the agent uses (services/phone/call-control.ts).
# Run it with the phone paired and connected; call it again while the phone is ringing.
set -uo pipefail

# The NixOS module only installs the unit (systemd.packages), so ofonod is D-Bus activated:
# "inactive" here is normal until the first call below starts it.
echo "== ofonod =="
echo "  unit: $(systemctl is-active ofono) (inactive is fine; the call below activates it)"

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
