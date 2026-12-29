#!/usr/bin/env bash
# Hardlink snapshot backup of CoveNet files + SQLite database.
# Set BACKUP_DEST to another disk for real protection.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${BACKUP_DEST:-}"
if [ -z "$DEST" ]; then
  echo "BACKUP_DEST is not set (example: /mnt/backup/CoveNet)" >&2
  exit 1
fi
if [ "${BACKUP_REQUIRE_MOUNT:-0}" = "1" ]; then
  MOUNT="${BACKUP_MOUNT:-$DEST}"
  # Touch the path so a systemd automount unit can mount the drive on demand.
  ls "$MOUNT" >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do
    mountpoint -q "$MOUNT" && break
    sleep 0.25
  done
  mountpoint -q "$MOUNT" || { echo "Backup disk is not mounted at $MOUNT; aborting" >&2; exit 1; }
fi

set -a
# shellcheck disable=SC1091
. "$APP_DIR/.env.local"
set +a

STAMP="$(date +%Y-%m-%d_%H%M%S)"
FILES_DIR="$DEST/files"
DB_DIR="$DEST/db"
LATEST="$FILES_DIR/latest"
TARGET="$FILES_DIR/$STAMP"

mkdir -p "$FILES_DIR" "$DB_DIR"
chmod 700 "$DEST"

if [ -d "$LATEST" ]; then
  rsync -a --link-dest="$LATEST" "$STORAGE_ROOT/" "$TARGET/"
else
  rsync -a "$STORAGE_ROOT/" "$TARGET/"
fi
[ -d "$TARGET" ] || { echo "Snapshot was not created: $TARGET" >&2; exit 1; }
ln -sfn "$TARGET" "$LATEST"
[ -d "$LATEST" ] || { echo "latest symlink is dangling: $LATEST" >&2; exit 1; }

sqlite3 "$APP_DIR/data/app.db" ".backup '$DB_DIR/app-$STAMP.db.tmp'"
mv "$DB_DIR/app-$STAMP.db.tmp" "$DB_DIR/app-$STAMP.db"

# Small config/secrets needed for a real restore. Kept 600 and inside the 700
# destination; the optional restic repository encrypts them off-site.
CONFIG_DIR="$DEST/config/$STAMP"
mkdir -p "$CONFIG_DIR"
chmod 700 "$DEST/config" "$CONFIG_DIR"
for file in "$APP_DIR/.env.local" "$APP_DIR/deploy/Caddyfile"; do
  [ -f "$file" ] || continue
  install -m 600 "$file" "$CONFIG_DIR/$(basename "$file")"
done
for dir in "$HOME/.cloudflared" "$HOME/.local/share/caddy"; do
  [ -d "$dir" ] || continue
  name="$(basename "$dir")"
  mkdir -p "$CONFIG_DIR/$name"
  chmod 700 "$CONFIG_DIR/$name"
  rsync -a --exclude '*.log' "$dir/" "$CONFIG_DIR/$name/"
done

# CrowdSec config/state and the CMS sync secret (root-owned container paths are
# read through the container so the backup script itself stays unprivileged).
CS_DIR="$CONFIG_DIR/crowdsec"
mkdir -p "$CS_DIR" "$CS_DIR/sync"
chmod 700 "$CS_DIR" "$CS_DIR/sync"
if [ -f "$APP_DIR/deploy/crowdsec/sync/cloudflare-sync.env" ]; then
  install -m 600 "$APP_DIR/deploy/crowdsec/sync/cloudflare-sync.env" "$CS_DIR/sync/cloudflare-sync.env"
fi
if command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' 2>/dev/null | grep -qx crowdsec; then
  (
    docker exec crowdsec tar -cf - -C / \
      etc/crowdsec/config.yaml \
      etc/crowdsec/local_api_credentials.yaml \
      etc/crowdsec/online_api_credentials.yaml \
      etc/crowdsec/acquis.d \
      etc/crowdsec/scenarios \
      var/lib/crowdsec/data/crowdsec.db 2>/dev/null || true
  ) | tar -xf - -C "$CS_DIR" 2>/dev/null || true
  if docker exec crowdsec test -f /etc/crowdsec/parsers/s02-enrich/cove-allowlist.yaml; then
    mkdir -p "$CS_DIR/etc/crowdsec/parsers/s02-enrich"
    docker exec crowdsec cat /etc/crowdsec/parsers/s02-enrich/cove-allowlist.yaml \
      > "$CS_DIR/etc/crowdsec/parsers/s02-enrich/cove-allowlist.yaml"
  fi
  chmod -R go-rwx "$CS_DIR"
fi

# Optional encrypted off-site copy. Initialise the repository once with
# `restic init`; RESTIC_PASSWORD_FILE must point to a 600 file outside the backup.
if [ -n "${RESTIC_REPOSITORY:-}" ] && command -v restic >/dev/null 2>&1; then
  restic backup --tag cove --host "$(hostname)" "$TARGET" "$DB_DIR/app-$STAMP.db" "$CONFIG_DIR"
fi

# Keep the last 14 daily snapshots. Sort by the timestamp in the name: rsync -a
# copies the source directory mtime, so mtime ordering is not reliable here.
ls -1d "$FILES_DIR"/20* 2>/dev/null | sort -r | tail -n +15 | xargs -r rm -rf
ls -1t "$DB_DIR"/app-*.db 2>/dev/null | tail -n +15 | xargs -r rm -f
ls -1d "$DEST/config"/20* 2>/dev/null | sort -r | tail -n +15 | xargs -r rm -rf

date -Is > "$DEST/last-backup.txt"
echo "Backup complete: $TARGET"
