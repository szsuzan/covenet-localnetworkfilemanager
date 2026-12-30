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

Every `SNAPSHOT_INTERVAL` seconds (default 60) it also pushes a JSON snapshot
(CrowdSec alerts/decisions, Cove access-log tail, sync health, current Cloudflare
edge list and 24h Cloudflare traffic + security-event analytics) to Supabase
table `security_snapshots`. The portfolio CMS reads it admin-only at
`/admin/security-logs` via `/api/admin/security-logs`. The same service polls
`security_snapshots` rows keyed `action:<uuid>` for manual ban/unban/allowlist
requests queued from the CMS. Allowlisted IPs are excluded from edge sync and
written to the CrowdSec parser `/etc/crowdsec/parsers/s02-enrich/cove-allowlist.yaml`
(reloaded with SIGHUP; optional expiry).

It also stores 5-minute history points under `history:<bucket>` (pruned after 7
days) for CMS trends, and emails new CrowdSec alerts via Resend (`RESEND_API_KEY`
and `ALERT_EMAIL` in the env file; optional `ALERT_WEBHOOK_URL` too), batching
alerts with `ALERT_COOLDOWN_SECONDS` (default 300). Decision origins synced are
`crowdsec,cscli,CAPI`; CAPI decisions only appear once the CrowdSec Console/online
API is enrolled. Edge sync caps the Cloudflare list at `MAX_EDGE_ITEMS` (default
9500) because the Free plan list limit is 10,000; local bans take priority over
community CAPI entries.

SSH detection: `ssh-journal-shipper.service` forwards `journalctl _COMM=sshd`
lines to `logs/ssh.log`, read by CrowdSec via `acquis.d/ssh.yaml`. Custom Cove
scenarios live in `scenarios/cove-*.yaml` and are bind-mounted into CrowdSec.
`security-healthcheck.timer` runs every 5 minutes and emails if services are
down or the snapshot is older than 10 minutes. Archived events are deduplicated
into `security_event_archive` and pruned after `ARCHIVE_RETENTION_DAYS` (default
30). Apply
`supabase/migrations/20261229000000_security_snapshots.sql` and
`supabase/migrations/20261229010000_security_event_archive.sql` in the portfolio
project once.

## Reconnect and resync

The host is a laptop that shuts down/sleeps often, so the sync loop is designed
to recover rather than fail actions:

- User services run with linger and `Restart=always`; Docker starts on demand
  through `docker.socket`; CrowdSec uses `restart: unless-stopped`.
- Sync waits for the CrowdSec container/LAPI before processing queued actions, so
  actions queued while the laptop was off stay pending instead of becoming errors.
- Completed action/control results are journalled in
  `logs/sync-outbox.json` until Supabase confirms the update, preventing duplicate
  re-execution when the network drops for a minute or the host reboots. An action
  interrupted mid-flight is marked for manual re-queue rather than retried blindly.
- Network failures use exponential backoff (30s → 60s → 120s) and reset on the
  first successful cycle; snapshots retry every 15s while failing.
- A startup guard avoids clearing a populated Cloudflare edge list while
  CrowdSec/CAPI is still loading its decisions.
- Cloudflare edge list, CrowdSec decisions/alerts, Cloudflare events (24h),
  history and archive all reconcile on the next successful cycle after boot.

## CMS engine control

`/admin/security-logs` remains the day-to-day ban/allowlist front end. The
super-admin-only `/admin/crowdsec` page (API `/api/admin/crowdsec`) queues
`control:<uuid>` rows in `security_snapshots`; the sync service executes them
through `sync/crowdsec_control.py` using fixed `cscli`/docker arguments (no
arbitrary shell). Covered controls: decision add/delete (IP/range/username,
ban/captcha/throttle), alert delete/flush, hub update/upgrade and
scenario/collection/parser/postoverflow install/remove/upgrade, simulation,
centralized allowlists, bouncers, machines, console/CAPI controls,
notification tests, reload/restart, and YAML-validated config editing with
automatic backups and LAPI health rollback. The engine snapshot is stored under
`cove-security.crowdsec.engine`.

## Setup

- Secret config lives in `sync/cloudflare-sync.env` (mode 600, gitignored):
  LAPI URL/key, Cloudflare token, account/zone/list IDs and Supabase URL/service-role key.
- The Cloudflare token needs **Account Rule Lists Edit** and **Zone Analytics Read**.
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
