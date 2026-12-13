#!/usr/bin/env bash
# Drift Ledger — deploy helper. Created 2026-12-06.
# Run manually after `forge login` (never executed automatically by CI).
#
# Usage: scripts/deploy-after-login.sh <your-site>.atlassian.net
#  1. Optionally loads local Node/Forge toolchain overrides from ./env.sh if present.
#  2. Registers the app (replaces the placeholder app.id in manifest.yml).
#  3. Deploys to the development environment.
#  4. Installs into Jira, then Confluence (Confluence is optional; needed for requirement pages).
#  5. Optionally stores a Notion integration token as an encrypted Forge variable.
#     The token is NEVER accepted as a command-line argument (shell history / `ps` exposure):
#     `forge variables set` prompts for the value itself, so it is typed into the Forge CLI only.
set -euo pipefail

SITE="${1:-}"
if [[ $# -gt 1 ]]; then
  echo "Refusing extra arguments: secrets must not be passed on the command line." >&2
  echo "The Notion token is requested interactively by the Forge CLI." >&2
  exit 1
fi
if [[ -z "$SITE" ]]; then
  echo "Usage: $0 <your-site>.atlassian.net" >&2
  exit 1
fi

cd "$(dirname "$0")/.."
if [[ -f ./env.sh ]]; then
  # shellcheck disable=SC1091
  source ./env.sh
fi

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

read -r -p "Store a Notion integration token now? [y/N] " WANT_NOTION
if [[ "$WANT_NOTION" =~ ^[Yy]$ ]]; then
  # No value argument: the Forge CLI prompts for it (input is not echoed to history or the process list).
  forge variables set -e development --encrypt NOTION_TOKEN
  forge deploy -e development
fi

echo "Done. Open a Jira project → Apps → Drift Ledger, then 'Load demo' (Preview only) to try it."
