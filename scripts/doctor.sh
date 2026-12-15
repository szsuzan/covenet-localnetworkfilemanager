#!/usr/bin/env bash
# Read-only health check for setup problems. Safe to run at any time.
set -uo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"
PASS=0 FAIL=0 WARN=0
ok() { PASS=$((PASS+1)); printf '  \033[32mOK\033[0m   %s\n' "$*"; }
bad() { FAIL=$((FAIL+1)); printf '  \033[31mFAIL\033[0m %s\n' "$*"; }
warn() { WARN=$((WARN+1)); printf '  \033[33mWARN\033[0m %s\n' "$*"; }
line() { printf '\n\033[1m%s\033[0m\n' "$*"; }

line "Runtime"
if command -v node >/dev/null; then ok "Node $(node -v) ($(command -v node))"; else bad "node not in PATH"; fi
if command -v npm >/dev/null; then ok "npm $(npm -v)"; else bad "npm not in PATH"; fi
for optional in ffmpeg magick pdftoppm sqlite3 jq openssl caddy; do
  command -v "$optional" >/dev/null && ok "$optional" || warn "$optional missing"
done

line "Configuration"
if [ -f .env.local ]; then
  ok ".env.local exists (mode $(stat -c %a .env.local))"
  # shellcheck disable=SC1091
  . ./.env.local
  [ -n "${ADMIN_PASSWORD:-}" ] && [ "${ADMIN_PASSWORD}" != "change-me-before-first-start" ] \
    && ok "ADMIN_PASSWORD is set" || warn "ADMIN_PASSWORD looks unset/default (only used for a new database)"
  [ -n "${STORAGE_ROOT:-}" ] && ok "STORAGE_ROOT=$STORAGE_ROOT" || bad "STORAGE_ROOT is empty"
  [ -d "${STORAGE_ROOT:-/nonexistent}" ] && [ -w "${STORAGE_ROOT:-/nonexistent}" ] \
    && ok "Storage is writable" || bad "Storage directory is missing or not writable"
else
  bad ".env.local is missing; run ./scripts/setup.sh"
fi
[ -d data ] && [ -w data ] && ok "data/ is writable" || bad "data/ is missing or not writable"
if [ -f data/app.db ]; then
  integrity="$(sqlite3 data/app.db 'PRAGMA quick_check;' 2>/dev/null || echo error)"
  [ "$integrity" = "ok" ] && ok "Database quick_check ok" || bad "Database check: $integrity"
else
  warn "No database yet (created on first start)"
fi

line "Build and ports"
[ -f .next/BUILD_ID ] && ok "Production build exists" || bad "No build; run npm run build or ./scripts/setup.sh"
if ss -ltn 2>/dev/null | grep -q ':3100 '; then ok "Port 3100 is listening"; else warn "Nothing on 3100"; fi
if ss -ltn 2>/dev/null | grep -q ':3000 '; then ok "Port 3000 is listening"; else warn "Nothing on 3000 (Caddy not running)"; fi
if curl -fsS --max-time 5 http://127.0.0.1:3100/api/health >/dev/null 2>&1; then
  ok "Health endpoint responds"
else
  bad "Health endpoint does not respond"
fi

line "Services"
if command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then
  for unit in fileshare.service cove-caddy.service fileshare-backup.timer fileshare-health.timer; do
    state="$(systemctl --user is-active "$unit" 2>/dev/null || true)"
    [ "$state" = "active" ] && ok "$unit active" || warn "$unit is ${state:-unknown}"
  done
else
  warn "systemd user bus unavailable"
fi

line "Backups and disk"
BACKUP="${BACKUP_DEST:-}"
if [ -z "$BACKUP" ] && [ -f "/run/media/$USER/COVE_BACKUP/Cove/last-backup.txt" ]; then
  BACKUP="/run/media/$USER/COVE_BACKUP/Cove"
fi
if [ -z "$BACKUP" ] && [ -f /mnt/cove-backup/Cove/last-backup.txt ]; then
  BACKUP=/mnt/cove-backup/Cove
fi
BACKUP="${BACKUP:-$HOME/Backups/Cove}"
if [ -f "$BACKUP/last-backup.txt" ]; then
  age=$(( ($(date +%s) - $(stat -c %Y "$BACKUP/last-backup.txt")) / 3600 ))
  [ "$age" -le 48 ] && ok "Last backup ${age}h ago" || warn "Last backup ${age}h ago"
else
  warn "No backup timestamp at $BACKUP/last-backup.txt"
fi
free="$(df -Pk / | awk 'NR==2 {print $4}')"
[ "${free:-0}" -gt $((10*1024*1024)) ] && ok "Disk free: $((free/1024/1024)) GB" || warn "Low disk: $((free/1024/1024)) GB"

line "Checkout"
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  [ -z "$(git status --porcelain)" ] && ok "Git checkout clean at $(git rev-parse --short HEAD)" \
    || warn "Git checkout has local changes"
else
  warn "Not a git checkout; the updater is unavailable"
fi

echo
echo "Result: $PASS ok, $WARN warning(s), $FAIL failure(s)"
[ "$FAIL" -eq 0 ]
