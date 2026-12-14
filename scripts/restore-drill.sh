#!/usr/bin/env bash
# Verify the newest snapshot: database integrity, readability, counts.
# Usage: BACKUP_DEST=/path ./scripts/restore-drill.sh
# Full file copy (needs free space): RESTORE_FULL=1 RESTORE_DIR=/path ./scripts/restore-drill.sh
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${BACKUP_DEST:-$HOME/Backups/Cove}"
LATEST="$DEST/files/latest"
DB="$(ls -1t "$DEST"/db/app-*.db 2>/dev/null | head -n 1 || true)"

[ -d "$LATEST" ] || { echo "No latest snapshot at $LATEST" >&2; exit 1; }
[ -n "$DB" ] || { echo "No database snapshot in $DEST/db" >&2; exit 1; }
SNAP="$(readlink -f "$LATEST")"
[ -d "$SNAP" ] || { echo "Latest snapshot is dangling: $LATEST" >&2; exit 1; }

TMP="$(mktemp -d "${HOME:-/tmp}/.cove-restore.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

cp -a "$DB" "$TMP/app.db"
chmod 600 "$TMP/app.db"
integrity="$(sqlite3 "$TMP/app.db" "PRAGMA integrity_check;")"
[ "$integrity" = "ok" ] || { echo "Database integrity failed: $integrity" >&2; exit 1; }

users="$(sqlite3 "$TMP/app.db" "SELECT COUNT(*) FROM users;")"
files="$(find "$SNAP" -type f | wc -l)"
dirs="$(find "$SNAP" -type d | wc -l)"
bytes="$(du -sb "$SNAP" | cut -f1)"

# Read a sample from the snapshot: proves the tree is readable without copying it.
sample_ok=0
while IFS= read -r file; do
  [ -n "$file" ] || continue
  head -c 1024 "$file" >/dev/null || { echo "Unreadable snapshot file: $file" >&2; exit 1; }
  sample_ok=$((sample_ok + 1))
done < <(find "$SNAP" -type f -print | head -n 25)

if [ "${RESTORE_FULL:-0}" = "1" ]; then
  target="${RESTORE_DIR:-$HOME/cove-restore-full}"
  rm -rf "$target"
  mkdir -p "$target"
  cp -a "$SNAP/." "$target/"
  cp -a "$DB" "$target/app.db"
  echo "Full copy restored to $target"
fi

echo "Restore drill OK"
echo "  snapshot: $LATEST"
echo "  database: $(basename "$DB") ($integrity)"
echo "  users:    $users"
echo "  files:    $files in $dirs directories"
echo "  bytes:    $bytes"
echo "  sampled:  $sample_ok file(s) readable"
echo "  temp DB:  removed"
