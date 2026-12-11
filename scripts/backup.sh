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

# Keep the last 14 daily snapshots. Sort by the timestamp in the name: rsync -a
# copies the source directory mtime, so mtime ordering is not reliable here.
ls -1d "$FILES_DIR"/20* 2>/dev/null | sort -r | tail -n +15 | xargs -r rm -rf
ls -1t "$DB_DIR"/app-*.db 2>/dev/null | tail -n +15 | xargs -r rm -f

date -Is > "$DEST/last-backup.txt"
echo "Backup complete: $TARGET"
