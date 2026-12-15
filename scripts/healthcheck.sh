#!/usr/bin/env bash
# Local health check: app endpoint, backup freshness and free disk.
set -uo pipefail

BASE="${COVE_HEALTH_URL:-http://127.0.0.1:3100/api/health}"
BACKUP="${COVE_BACKUP_STAMP:-$HOME/Backups/Cove/last-backup.txt}"
MIN_FREE_KB=$((10 * 1024 * 1024))
problems=()

if ! curl -fsS --max-time 10 "$BASE" >/dev/null; then
  problems+=("app health endpoint failed")
fi

if [ -f "$BACKUP" ] && [ $(( $(date +%s) - $(stat -c %Y "$BACKUP") )) -gt 172800 ]; then
  problems+=("backup is older than 2 days")
fi

free_kb=$(df -Pk / | awk 'NR==2 {print $4}')
if [ -n "$free_kb" ] && [ "$free_kb" -lt "$MIN_FREE_KB" ]; then
  problems+=("less than 10 GB free on / (${free_kb} KB)")
fi

if [ ${#problems[@]} -eq 0 ]; then
  exit 0
fi

message="CoveNet health check: $(IFS='; '; echo "${problems[*]}")"
logger -t cove-health "$message" 2>/dev/null || true

# Local opt-out for desktop/webhook alerts while still logging the result.
if [ "${COVE_NO_ALERTS:-0}" = "1" ]; then
  echo "$message" >&2
  exit 0
fi

if [ -n "${COVE_ALERT_URL:-}" ]; then
  curl -fsS --max-time 10 -d "$message" "$COVE_ALERT_URL" >/dev/null || true
fi

if command -v notify-send >/dev/null 2>&1; then
  notify-send -u critical "CoveNet" "$message" 2>/dev/null || true
fi

echo "$message" >&2
exit 1
