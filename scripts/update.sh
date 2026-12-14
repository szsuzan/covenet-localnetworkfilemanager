#!/usr/bin/env bash
# Safe updater: backs up the database, builds before replacing the running app,
# restarts services and checks health. Aborts if the checkout has local changes.
#   ./scripts/update.sh          interactive
#   ./scripts/update.sh --yes    no prompt
#   ./scripts/update.sh --check  only show what would change
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"
YES=0
CHECK=0
for arg in "$@"; do
  case "$arg" in
    --yes|-y) YES=1 ;;
    --check) CHECK=1 ;;
    -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

git rev-parse --is-inside-work-tree >/dev/null 2>&1 || {
  echo "This is not a git checkout. Re-clone the project to use the updater." >&2
  exit 1
}
if [ -n "$(git status --porcelain)" ]; then
  echo "Local changes detected. Commit or stash them first:" >&2
  git status --short >&2
  echo "  git stash && ./scripts/update.sh" >&2
  exit 1
fi

OLD="$(git rev-parse --short HEAD)"
git fetch --quiet origin
UPSTREAM="origin/$(git symbolic-ref --short HEAD)"
git rev-parse --verify "$UPSTREAM" >/dev/null 2>&1 || {
  echo "No upstream branch $UPSTREAM. Set one with: git branch --set-upstream-to=origin/main" >&2
  exit 1
}
BEHIND="$(git rev-list --count HEAD.."$UPSTREAM")"
AHEAD="$(git rev-list --count "$UPSTREAM"..HEAD)"
echo "Current: $OLD   updates available: $BEHIND"
[ "$CHECK" = "1" ] && exit 0
[ "$BEHIND" -gt 0 ] || [ "$AHEAD" -gt 0 ] || { echo "Already up to date."; exit 0; }
if [ "$YES" != "1" ]; then
  read -r -p "Install $BEHIND update(s)? [y/N] " answer
  case "$answer" in y|Y|yes|YES) ;; *) echo "Cancelled."; exit 0 ;; esac
fi

mkdir -p data/backups
chmod 700 data/backups
STAMP="$(date +%Y-%m-%d_%H%M%S)"
sqlite3 data/app.db ".backup 'data/backups/pre-update-$STAMP.db'"
echo "Database backup: data/backups/pre-update-$STAMP.db"

git pull --ff-only 2>/dev/null || {
  if git merge-base --is-ancestor HEAD "$UPSTREAM"; then
    echo "Could not fast-forward. Commit or stash local work and retry." >&2
    exit 1
  fi
  if [ "$AHEAD" -gt 0 ]; then
    echo "Local commits exist and the remote history changed. Rebase or reset manually." >&2
    exit 1
  fi
  echo "Remote history was rewritten (for example after a scrub); aligning the clean checkout."
  git reset --hard "$UPSTREAM"
}
npm ci

SERVICE=0
if systemctl --user is-active fileshare.service >/dev/null 2>&1; then
  SERVICE=1
  systemctl --user stop fileshare.service
fi

# Keep the previous build so a failed build can be rolled back immediately.
rm -rf .next.update-backup
if [ -d .next ]; then mv .next .next.update-backup; fi
if ! npm run build; then
  echo "Build failed; rolling back to $OLD." >&2
  rm -rf .next
  [ -d .next.update-backup ] && mv .next.update-backup .next
  git reset --hard "$OLD"
  npm ci
  [ "$SERVICE" = "1" ] && systemctl --user start fileshare.service
  echo "Rolled back to $OLD." >&2
  exit 1
fi

if [ "$SERVICE" = "1" ]; then
  systemctl --user start fileshare.service
fi

sleep 2
HEALTH_URL="http://127.0.0.1:3100/api/health"
if ! curl -fsS --max-time 10 "$HEALTH_URL" >/dev/null; then
  echo "Health check failed; rolling back to $OLD." >&2
  [ "$SERVICE" = "1" ] && systemctl --user stop fileshare.service
  rm -rf .next
  [ -d .next.update-backup ] && mv .next.update-backup .next
  git reset --hard "$OLD"
  npm ci
  [ "$SERVICE" = "1" ] && systemctl --user start fileshare.service
  echo "Rolled back to $OLD. Check logs with: journalctl --user -u fileshare -n 100" >&2
  exit 1
fi
rm -rf .next.update-backup

if systemctl --user is-active cove-caddy.service >/dev/null 2>&1; then
  systemctl --user restart cove-caddy.service
fi
echo "Updated $OLD -> $(git rev-parse --short HEAD); health check passed."
