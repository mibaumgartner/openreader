#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "[intel-mac] Node.js was not found on PATH. Install Node.js 22+ (26 recommended) first." >&2
  exit 1
fi

exec node "$REPO_ROOT/scripts/intel-mac-run.mjs" "$@"
