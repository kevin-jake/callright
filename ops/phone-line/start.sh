#!/usr/bin/env bash
# Starts the agent as the phone line: inbound only, over Bluetooth HFP, in personal assistant
# mode. Used by ops/phone-line/systemd/voice-agent-phone.service, and runnable by hand.
#
# The repo root is derived from this script's own location, so the same file works from a git
# worktree or from a merged checkout without editing the unit.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# The credentials live with the machine, not the branch: .env is gitignored, so a git worktree
# has none and the first service start came up without GEMINI_API_KEY, silently forwarding every
# call. Prefer this checkout's .env, fall back to the main one, and say so if neither exists.
ENV_FILE="${PHONE_LINE_ENV_FILE:-}"
if [[ -z "${ENV_FILE}" ]]; then
  for candidate in "${ROOT}/apps/agent/.env" "${HOME}/callright/apps/agent/.env"; do
    if [[ -f "${candidate}" ]]; then
      ENV_FILE="${candidate}"
      break
    fi
  done
fi

if [[ -n "${ENV_FILE}" ]]; then
  echo "[phone-line] env from ${ENV_FILE}"
  set -a
  # shellcheck disable=SC1091
  source "${ENV_FILE}"
  set +a
else
  echo "[phone-line] no .env found; the agent will forward calls instead of answering" >&2
fi

# What makes this box the phone line rather than a generic front desk. Set after the .env and not
# conditionally: .env still carries AGENT_ROLE=generic_business_frontdesk from the front-desk
# days, and letting it win started the service as a receptionist -- which also rewrote the stored
# prompt. This file decides how the line behaves; .env supplies credentials.
export AGENT_ROLE=personal_assistant
export TELEPHONY_PROVIDER=phone
# No USB cable on this host: adb cannot drive the handset, oFono over the Bluetooth pairing can.
export PHONE_CALL_CONTROL=ofono
export PHONE_COUNTRY_CODE=63
export CALL_RECORDING_ENABLED=true
export CALL_RECORDING_DIR="${HOME}/callright/apps/agent/recordings"
# The dashboard's database, so calls appear there and contacts stay in one place. Not DATABASE_URL
# from .env: that path is relative to the checkout, and a git worktree has no dev.db of its own.
export AGENT_SQLITE_DATABASE_URL="file:${HOME}/callright/apps/web/prisma/dev.db"
export AGENT_PORT="${AGENT_PORT:-3012}"

cd "${ROOT}/apps/agent"
exec bash "${ROOT}/scripts/run-agent.sh" dev
