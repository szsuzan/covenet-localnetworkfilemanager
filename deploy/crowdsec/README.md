# CrowdSec + Cloudflare edge protection

Caddy's loopback tunnel listener (`https://127.0.0.1:3102`) writes JSON access
logs with the real client IP to `logs/cove-access.log`. The CrowdSec container
(`docker-compose.yml`) tails it using `acquis.d/cove-caddy.yaml` and creates ban
decisions for probes and other HTTP attacks.

`sync/cloudflare-list-sync.py` runs as the user service
`cloudflare-list-sync.service` and syncs active CrowdSec IP bans (origins
`crowdsec,cscli`) to the Cloudflare account IP list `edge_bans`. A zone WAF
custom rule, `(ip.src in $edge_bans)`, applies `managed_challenge` at the edge
for the whole zone.

## Setup

- Secret config lives in `sync/cloudflare-sync.env` (mode 600, gitignored):
  LAPI URL/key, Cloudflare token, account ID and list ID.
- The Cloudflare token only needs **Account Rule Lists Edit**.
- Keep `crowdsec` out of the list name; Cloudflare limits such lists to one
  bulk update per 24 hours. `edge_bans` avoids that limit.
- Cloudflared routes `cove.sujan-shrestha.info.np` to
  `https://127.0.0.1:3102` with `originRequest.noTLSVerify: true`.
- Install the user service from `deploy/systemd-user/cloudflare-list-sync.service`
  into `~/.config/systemd/user/`, then `systemctl --user enable --now cloudflare-list-sync.service`.

## Verify / rollback

- `systemctl --user status cloudflare-list-sync`, `journalctl --user -u cloudflare-list-sync`
- `curl -sS https://127.0.0.1:8080/v1/decisions ...` or `docker exec crowdsec cscli decisions list`
- Check the Cloudflare list items API or send a test request from a banned IP.
- Rollback: stop/disable `cloudflare-list-sync.service`, remove the WAF rule and
  `edge_bans` list, point cloudflared back to `http://127.0.0.1:3100`, and
  restore the previous `deploy/Caddyfile`.
