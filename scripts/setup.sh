#!/usr/bin/env bash
# First-time setup for CoveNet. Safe to re-run: existing .env.local is kept.
#   ./scripts/setup.sh          production (Caddy + systemd user services)
#   ./scripts/setup.sh --dev    local HTTP development
#   ./scripts/setup.sh --check  only check prerequisites
# Non-interactive: ADMIN_PASSWORD=... STORAGE_ROOT=... ./scripts/setup.sh --yes
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"
MODE="prod"
ASSUME_YES=0
CHECK_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --dev) MODE="dev" ;;
    --yes|-y) ASSUME_YES=1 ;;
    --check) CHECK_ONLY=1 ;;
    -h|--help)
      sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok() { printf '  \033[32mOK\033[0m   %s\n' "$*"; }
warn() { printf '  \033[33mWARN\033[0m %s\n' "$*"; }
die() { printf '  \033[31mFAIL\033[0m %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

say "1/5 Checking prerequisites"
have git || die "git is missing. Install git first."
have node || die "Node.js is missing. Install Node.js 20 or newer."
have npm || die "npm is missing. Install it with Node.js."
node_major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$node_major" -ge 20 ] || die "Node.js $(node -v) is too old; use 20 or newer."
ok "Node.js $(node -v)"
have sqlite3 || die "sqlite3 is missing (needed for backups)."
ok "sqlite3 $(sqlite3 --version | cut -d' ' -f1)"
if [ "$MODE" = "prod" ]; then
  have caddy || die "caddy is missing. Install Caddy, or use --dev."
  ok "caddy $(caddy version | head -1)"
fi
for optional in ffmpeg magick pdftoppm jq openssl; do
  if have "$optional"; then ok "$optional"; else warn "$optional not found (some previews/transcoding will be unavailable)"; fi
done
[ "$(id -u)" -ne 0 ] || warn "Running as root is not recommended; use your normal user."

if [ "$CHECK_ONLY" = "1" ]; then
  say "Checks complete (--check made no changes)"
  exit 0
fi

say "2/5 Configuration"
if [ -f .env.local ]; then
  ok ".env.local already exists; keeping it"
  # shellcheck disable=SC1091
  . ./.env.local
  STORAGE_ROOT="${STORAGE_ROOT:-$HOME/FileShare}"
else
  storage_default="${STORAGE_ROOT:-$HOME/FileShare}"
  admin_default="${ADMIN_USERNAME:-admin}"
  if [ "$ASSUME_YES" = "1" ]; then
    STORAGE_ROOT="${STORAGE_ROOT:-$storage_default}"
    ADMIN_USERNAME="${ADMIN_USERNAME:-$admin_default}"
    ADMIN_PASSWORD="${ADMIN_PASSWORD:-}"
    [ -n "$ADMIN_PASSWORD" ] || die "Set ADMIN_PASSWORD for non-interactive setup."
    COOKIE_SECURE="${COOKIE_SECURE:-$([ "$MODE" = prod ] && echo 1 || echo 0)}"
    PUBLIC_LINK_ORIGIN="${PUBLIC_LINK_ORIGIN:-}"
  else
    read -r -p "  File storage directory [$storage_default]: " STORAGE_ROOT
    STORAGE_ROOT="${STORAGE_ROOT:-$storage_default}"
    read -r -p "  Admin username [$admin_default]: " ADMIN_USERNAME
    ADMIN_USERNAME="${ADMIN_USERNAME:-$admin_default}"
    while true; do
      read -r -s -p "  Admin password (min 10 chars, no spaces/quotes): " ADMIN_PASSWORD
      echo
      read -r -s -p "  Repeat password: " password2
      echo
      [ "$ADMIN_PASSWORD" = "$password2" ] || { warn "Passwords do not match."; continue; }
      [ "${#ADMIN_PASSWORD}" -ge 10 ] || { warn "Use at least 10 characters."; continue; }
      case "$ADMIN_PASSWORD" in
        *" "*|*"'"*|*'"'*) warn "Avoid spaces and quote characters."; continue ;;
      esac
      break
    done
    COOKIE_SECURE="$([ "$MODE" = prod ] && echo 1 || echo 0)"
    PUBLIC_LINK_ORIGIN=""
    read -r -p "  Public/Tailscale link host (optional, e.g. https://host.tailnet.ts.net:3000): " PUBLIC_LINK_ORIGIN
  fi
  umask 077
  {
    echo "STORAGE_ROOT='$STORAGE_ROOT'"
    echo "ADMIN_USERNAME='$ADMIN_USERNAME'"
    echo "ADMIN_PASSWORD='$ADMIN_PASSWORD'"
    echo "COOKIE_SECURE=$COOKIE_SECURE"
    echo "TRUST_PROXY=1"
    [ -n "$PUBLIC_LINK_ORIGIN" ] && echo "PUBLIC_LINK_ORIGIN='$PUBLIC_LINK_ORIGIN'"
  } > .env.local
  ok "Wrote .env.local"
fi

mkdir -p "$STORAGE_ROOT"/{Public,Private}
chmod 700 "$STORAGE_ROOT"
ok "Storage ready at $STORAGE_ROOT"

say "3/5 Installing dependencies"
if [ -f package-lock.json ]; then npm ci; else npm install; fi
ok "Dependencies installed"

say "4/5 Building"
npm run build
ok "Build complete"

if [ "$MODE" = "dev" ]; then
  say "5/5 Ready (development)"
  echo "  Start with:  npm run dev"
  echo "  Then open:   http://127.0.0.1:3101"
  exit 0
fi

say "5/5 Services and TLS"
if ! have systemctl; then
  warn "systemd not found; start manually with: npm start"
  exit 0
fi
if ! systemctl --user show-environment >/dev/null 2>&1; then
  die "The systemd user bus is unavailable. Log in normally (not via su) and retry."
fi

if [ ! -f "$HOME/.local/share/caddy/pki/authorities/local/root.crt" ]; then
  ./scripts/init-ca.sh || die "Could not create the local Caddy CA."
fi
./scripts/install-services.sh
if [ "$(id -u)" -ne 0 ] && [ -r "$HOME/.local/share/caddy/pki/authorities/local/root.key" ]; then
  ./deploy/issue-cert.sh || die "Certificate issuance failed. See docs/OPERATIONS.md#certificate-bootstrap."
fi
systemctl --user enable --now fileshare.service
if have caddy; then systemctl --user enable --now cove-caddy.service; fi
systemctl --user start fileshare-health.service || true
if loginctl enable-linger "$USER" 2>/dev/null; then
  ok "User services will start at boot"
else
  warn "Run this once so services start at boot: sudo loginctl enable-linger $USER"
fi

sleep 2
if curl -fsS http://127.0.0.1:3100/api/health >/dev/null 2>&1; then
  ok "CoveNet health check passed"
else
  warn "App is not answering on 127.0.0.1:3100 yet; run ./scripts/doctor.sh"
fi

cat <<EOF

Setup finished.

  Open:      https://$(hostname).local:3000
  Health:    http://127.0.0.1:3100/api/health
  Logs:      journalctl --user -u fileshare -u cove-caddy -n 100
  Diagnose:  ./scripts/doctor.sh
  Update:    ./scripts/update.sh

On each device, open /cove-ca.crt once and trust the CoveNet CA.
EOF
