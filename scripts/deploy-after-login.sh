#!/usr/bin/env bash
# Drift Ledger — deploy helper. Created 2026-12-06.
# DOCUMENTED ONLY: run this manually AFTER `forge login`. It is never executed by CI or agents.
#
# Usage: scripts/deploy-after-login.sh <your-site>.atlassian.net [NOTION_TOKEN]
#  1. Loads the private Node/Forge toolchain from env.sh.
#  2. Registers the app (replaces the placeholder app.id in manifest.yml).
#  3. Deploys to the development environment.
#  4. Installs into Jira, then Confluence (Confluence is optional; needed for requirement pages).
#  5. Optionally stores a Notion integration token as an encrypted Forge variable.
set -euo pipefail

SITE="${1:-}"
NOTION_TOKEN_VALUE="${2:-}"
if [[ -z "$SITE" ]]; then
  echo "Usage: $0 <your-site>.atlassian.net [NOTION_TOKEN]" >&2
  exit 1
fi

cd "$(dirname "$0")/.."
# shellcheck disable=SC1091
source ./env.sh

forge whoami >/dev/null || { echo "Run 'forge login' first." >&2; exit 1; }

if grep -q '00000000-0000-0000-0000-000000000000' manifest.yml; then
  forge register "Drift Ledger"
fi

npm install
npm test
forge lint

forge deploy -e development
forge install -e development --site "$SITE" --product jira
forge install -e development --site "$SITE" --product confluence || echo "Confluence install skipped/failed (optional)."

if [[ -n "$NOTION_TOKEN_VALUE" ]]; then
  forge variables set -e development --encrypt NOTION_TOKEN "$NOTION_TOKEN_VALUE"
  forge deploy -e development
fi

echo "Done. Open a Jira project → Apps → Drift Ledger, then 'Load demo' (Preview only) to try it."
