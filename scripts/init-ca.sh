#!/usr/bin/env bash
# Create Caddy's local root CA if it does not exist yet. No-op when present.
set -euo pipefail

CA_DIR="$HOME/.local/share/caddy/pki/authorities/local"
if [ -f "$CA_DIR/root.crt" ] && [ -f "$CA_DIR/root.key" ]; then
  echo "Caddy local CA already exists"
  exit 0
fi
command -v caddy >/dev/null || { echo "caddy is not installed" >&2; exit 1; }

TMP="$(mktemp -d)"
PORT=$((20000 + RANDOM % 20000))
trap 'kill "${CADDY_PID:-0}" 2>/dev/null || true; rm -rf "$TMP"' EXIT
cat > "$TMP/Caddyfile" <<EOF
{
	admin off
	auto_https disable_redirects
}
https://localhost:$PORT {
	tls internal
	respond "ok"
}
EOF
caddy run --config "$TMP/Caddyfile" --adapter caddyfile >"$TMP/log" 2>&1 &
CADDY_PID=$!
for _ in $(seq 1 50); do
  [ -f "$CA_DIR/root.crt" ] && [ -f "$CA_DIR/root.key" ] && break
  sleep 0.2
done
kill "$CADDY_PID" 2>/dev/null || true
wait "$CADDY_PID" 2>/dev/null || true
if [ ! -f "$CA_DIR/root.crt" ] || [ ! -f "$CA_DIR/root.key" ]; then
  echo "Caddy did not create a local CA. Log:" >&2
  tail -20 "$TMP/log" >&2 || true
  exit 1
fi
chmod 700 "$CA_DIR"
chmod 600 "$CA_DIR/root.key"
chmod 644 "$CA_DIR/root.crt"
echo "Created Caddy local CA in $CA_DIR"
