#!/usr/bin/env bash
# Build and restart the live app. Caddy keeps serving TLS on 3000.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Build before touching the running server so a failed build does not leave
# Next serving a half-replaced .next tree.
systemctl --user stop fileshare.service
trap 'systemctl --user start fileshare.service' EXIT
npm run build
systemctl --user start fileshare.service
trap - EXIT
sleep 2
curl -fsS --cacert public/cove-ca.crt -o /dev/null \
  -w "CoveNet is up: %{http_code}\n" https://127.0.0.1:3000/login
