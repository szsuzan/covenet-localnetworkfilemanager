#!/usr/bin/env bash
# Install the user-level systemd units for this checkout. Re-run after moving
# the project or changing the Node/Caddy binary.
#   ./scripts/install-services.sh            install units
#   ./scripts/install-services.sh --start    install, enable and start
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
START=0
[ "${1:-}" = "--start" ] && START=1

NODE_BIN="$(command -v node || true)"
CADDY_BIN="$(command -v caddy || true)"
[ -n "$NODE_BIN" ] || { echo "node is not in PATH" >&2; exit 1; }

mkdir -p "$UNIT_DIR"
for unit in fileshare.service cove-caddy.service fileshare-backup.service \
  fileshare-backup.timer fileshare-health.service fileshare-health.timer; do
  src="$APP_DIR/deploy/systemd-user/$unit"
  [ -f "$src" ] || continue
  if [ "$unit" = "cove-caddy.service" ] && [ -z "$CADDY_BIN" ]; then continue; fi
  sed \
    -e "s|%h/Development/InternalWebSharing|$APP_DIR|g" \
    -e "s|/usr/bin/env node|$NODE_BIN|g" \
    -e "s|%h/.local/bin/caddy|$CADDY_BIN|g" \
    "$src" > "$UNIT_DIR/$unit"
done

systemctl --user daemon-reload
systemctl --user enable fileshare-backup.timer fileshare-health.timer >/dev/null
if [ "$START" = "1" ]; then
  systemctl --user enable --now fileshare.service
  if [ -n "$CADDY_BIN" ]; then
    systemctl --user enable --now cove-caddy.service
  fi
  systemctl --user start fileshare-health.service || true
fi
echo "Installed units in $UNIT_DIR"
[ "$START" = "1" ] && echo "fileshare and caddy are running (health output above, if any)"
[ -z "$CADDY_BIN" ] && echo "caddy not found; the TLS proxy unit was skipped."
