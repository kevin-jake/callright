#!/usr/bin/env bash
# One-shot live test of the oFono call-control path: wait for a ring, answer it through the
# agent's own CallControl, then show whether the HFP audio nodes appear. Hangs up at the end.
set -uo pipefail
cd "$(dirname "$0")/../apps/agent"
export PHONE_CALL_CONTROL=ofono
run() { npx tsx src/services/phone/ofono-live-check.ts "$@" 2>&1 | tail -2; }

echo "waiting up to 40s for a ring..."
for _ in $(seq 1 40); do
  out=$(run)
  echo "  $out"
  case "$out" in
    *"state=1"*)
      echo "== answering through CallControl =="
      run answer
      sleep 3
      echo "== HFP audio nodes (the real question) =="
      pw-cli ls Node 2>/dev/null | grep -iE "bluez_input|bluez_output" || echo "  NONE -- oFono backend does not publish node pair"
      echo "== links into the sink =="
      pw-link -l 2>/dev/null | grep -i bluez_output || echo "  none"
      sleep 2
      echo "== hanging up =="
      run hangup
      exit 0
      ;;
  esac
done
echo "no ring seen in 40s"
exit 1
