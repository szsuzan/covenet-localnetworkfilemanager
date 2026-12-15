# CoveNet operations

Install, run, certificate, backup and troubleshooting notes for the CoveNet server.
For user and admin behavior see the [User guide](USER_GUIDE.md) and
[Admin guide](ADMIN_GUIDE.md).

## Architecture

<p align="center">
  <img src="assets/architecture.svg" alt="CoveNet architecture" width="100%">
</p>

```
LAN / Tailscale client
  │  HTTPS :3000  (plain HTTP gets a 308 redirect)
  ▼
Caddy  ──  TLS, static certificate, security headers, reverse proxy
  │  127.0.0.1:3100
  ▼
Next.js  ──  app, APIs, streaming, thumbnails, HLS jobs
  ├── SQLite        data/app.db (users, sessions, shares, links, owners, audit)
  ├── /srv/cove/files/{Public,Private}  (Private grants are read-only)
  └── data/{uploads,thumbs,previews,avatars,hls,trash}

Public client ── HTTPS ── Cloudflare edge (WAF/TLS)
                            └── cloudflared tunnel ── 127.0.0.1:3100
```

Only Caddy listens on the network. Next is loopback-only. Caddy's built-in
`http_redirect` wrapper turns plain HTTP on port 3000 into a `308` to the same
URL over HTTPS; there is no separate HTTP port and no mux process.

Caddy only proxies the app for loopback, private LAN, Tailscale and the current
LAN IPv6 prefix. Direct public IPv6/IPv4 is blocked by UFW; Caddy would also
return `404` to a non-local source if it were reachable. Set the current
LAN IPv6 prefix in the `cove-caddy` unit (`Environment=LAN_IPV6_PREFIX=.../64`)
after a network change; the repository default only trusts ULA/link-local.

The installed host also exposes the whole public hostname `cove.example.com`
through a Cloudflare Tunnel that points at `http://127.0.0.1:3100` (Next
directly). Cloudflare provides edge TLS, WAF/managed rules, Bot Fight Mode and
rate limits. Direct public origin ports remain blocked by UFW; do not add a
public `3000`/`443` rule. The tunnel bypasses Caddy, so Caddy's `request_body`
limit and private-IP filter do not apply to public traffic; Next enforces the
upload/login caps itself.

<p align="center">
  <img src="assets/trust-boundaries.svg" alt="CoveNet trust boundaries" width="100%">
</p>

## Prerequisites

- Linux with systemd user services and linger enabled.
- Node.js 20.9+ and npm (tested with Node 26).
- `ffmpeg`/`ffprobe` for video metadata, HLS and thumbnails.
- ImageMagick (`magick` or `convert`) for HEIC/TIFF previews. Its HEIC delegate
  needs `libheif` (`sudo pacman -S libheif`); without it, HEIC thumbnails and
  previews fail with `no decode delegate`.
- `pdftoppm` (poppler) for PDF thumbnails.
- Caddy with the `http_redirect` listener wrapper (tested with 2.11.7).
- `rsync` and `sqlite3` for backups.
- Optional: `tailscale`, `dnsmasq`, `ufw` for remote access, hotspot and firewall.

## Install

The beginner path is the setup script:

```bash
git clone https://github.com/szsuzan/covenet-localnetworkfilemanager.git cove
cd cove
./scripts/setup.sh
```

It is safe to re-run and keeps an existing `.env.local`. Use `--dev` for a local
HTTP instance, `--check` to test prerequisites, or `--yes` with
`ADMIN_PASSWORD`/`STORAGE_ROOT` in the environment for automation.

### Manual install

```bash
git clone https://github.com/szsuzan/covenet-localnetworkfilemanager.git cove
cd cove
npm ci
cp .env.example .env.local
```

Edit `.env.local`:

```ini
STORAGE_ROOT=/srv/cove/files
ADMIN_USERNAME=admin
ADMIN_PASSWORD=change-this-before-first-start
COOKIE_SECURE=1
TRUST_PROXY=1
PUBLIC_LINK_ORIGIN=https://cove.example.com
```

`PUBLIC_LINK_ORIGIN` is the stable host used in every temporary link. Use a name
that resolves for the recipient and matches the certificate (the Tailscale DNS
name is the usual choice). Links then keep working when the laptop changes
networks. If unset, links use the hostname you browse with; raw IPs are unstable.

`ADMIN_PASSWORD` is only used when the database has no users. Changing it later
does not reset an existing admin password.

Build and install the user units:

```bash
npm run build
./scripts/install-services.sh --start
```

`install-services.sh` writes the units for the actual checkout path and Node/Caddy
binaries, so the project can live anywhere. Enable lingering once so the services
start at boot:

```bash
loginctl enable-linger "$USER"
```

### Certificate bootstrap

`deploy/issue-cert.sh` signs a certificate with Caddy's local root CA. On an
existing CoveNet machine that CA is already at:

```
~/.local/share/caddy/pki/authorities/local/root.crt
~/.local/share/caddy/pki/authorities/local/root.key
```

On a brand-new machine, let Caddy create its local CA once (for example by
starting it briefly with a temporary `tls internal` site), then stop it. If the
files above are missing, the certificate script exits with an error instead of
creating a second CA.

Then issue the CoveNet certificate and start the services:

```bash
./deploy/issue-cert.sh
systemctl --user enable --now fileshare.service cove-caddy.service
```

Create the storage directories if they do not exist:

```bash
mkdir -p /srv/cove/files/{Public,Private}
chmod 700 /srv/cove/files
```

## Services

The units are user-level and enabled at boot (`cloudflared-cove` only when the
public hostname is used):

```bash
systemctl --user status fileshare cove-caddy cloudflared-cove
systemctl --user restart fileshare          # after a build
systemctl --user restart cove-caddy         # after a certificate change
systemctl --user restart cloudflared-cove   # after tunnel ingress changes
journalctl --user -u fileshare -u cove-caddy -u cloudflared-cove -n 100 --no-pager
```

`./scripts/deploy.sh` builds the app, restarts `fileshare`, and verifies HTTPS.
If an older system unit exists, remove it so it cannot compete for port 3000:

```bash
sudo systemctl disable --now fileshare.service
sudo rm -f /etc/systemd/system/fileshare.service
sudo systemctl daemon-reload
```

Only the user-level `fileshare` and `cove-caddy` units should remain. If
`disable` says the unit is not loaded, it was already removed; that is fine.

### Health checks

```bash
ss -ltnp | grep -E ':3000|:3100'
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' http://127.0.0.1:3000/login
curl -s --cacert public/cove-ca.crt -o /dev/null -w '%{http_code}\n' \
  https://127.0.0.1:3000/login
curl -s -o /dev/null -w '%{http_code}\n' https://cove.example.com/login
systemctl --user is-active fileshare cove-caddy cloudflared-cove
test -e $HOME/Backups/Cove/last-backup.txt && cat $HOME/Backups/Cove/last-backup.txt
curl -fsS http://127.0.0.1:3100/api/health
systemctl --user list-timers fileshare-health.timer --no-pager
```

`fileshare-health.timer` runs `scripts/healthcheck.sh` every 30 minutes and
checks the app endpoint, backup freshness (two days) and free disk space (10 GB).
A failure is logged to the journal and, if set, posted to `COVE_ALERT_URL` and
shown with `notify-send`.

Expected: HTTP `308` to `https://…:3000/login`; LAN and public HTTPS `200`;
all three services `active`; the backup timestamp is younger than two days.
Port `3000` belongs to Caddy, `3100` to Next, and `3100` must not be reachable
from the LAN.

## Certificate and CA

The certificate is static and signed directly by the Caddy local root CA:

```bash
./deploy/issue-cert.sh
```

What the script does:

- detects the current LAN IP and Tailscale IP/name;
- builds SANs for `HOST.local`, `localhost`, `127.0.0.1`, `10.42.0.1`, the LAN IP,
  the Tailscale IP and the MagicDNS name;
- signs a 397-day leaf with the Caddy root CA;
- writes `data/caddy/cove.crt` and `data/caddy/cove.key`;
- copies the root CA to `public/cove-ca.crt`;
- restarts `cove-caddy`.

Re-run it after a LAN/Tailscale address change and before expiry. The private key
is mode `600` under `data/`; keep it there. HSTS is enabled
(`max-age=15552000`), so LAN clients must trust the CA; the public hostname uses
Cloudflare's certificate and is unaffected.

### Trust the CA on a client

First visit `https://HOST.local:3000`, continue past the warning, and download
`/cove-ca.crt` from the login page. Then install it as a trusted root/CA:

- **Linux / Chrome / Brave:** import into the browser or NSS store, or use the
  OS trust store where supported.
- **Firefox:** Settings → Privacy & Security → Certificates → View Certificates
  → Authorities → Import.
- **macOS:** Keychain Access → System → import the certificate → Trust → Always
  Trust.
- **Windows:** double-click the certificate → Install Certificate → Local
  Machine → Trusted Root Certification Authorities.
- **iPhone/iPad:** download the profile, install it in Settings → General → VPN
  & Device Management, then enable full trust in Settings → General → About →
  Certificate Trust Settings.
- **Android:** Settings → Security → Encryption & credentials → Install a
  certificate → CA certificate (wording varies by vendor).

Do not distribute the root CA private key. Only `public/cove-ca.crt` (the public
root certificate) is meant for clients.

## Network access

### LAN / mDNS

`HOST.local` is advertised by Avahi and follows the laptop's current address.
Multicast/mDNS must be allowed on the Wi-Fi. Use the current LAN IP as a fallback:

```bash
hostname -I
```

### Tailscale

```bash
sudo tailscale up
sudo tailscale set --operator="$USER"
sudo ufw allow in on tailscale0 to any port 3000 proto tcp comment 'CoveNet Tailscale'
sudo ufw allow in on tailscale0 to any port 3000 proto udp comment 'CoveNet Tailscale'
tailscale status
tailscale ip -4
```

Use `https://TAILSCALE-IP:3000` or
`https://HOST.TAILNET.ts.net:3000`, and install the CoveNet CA on the remote
device. Port 3000 is the only inbound port; no public funnel is needed.

### Firewall

Check `grep '^ENABLED' /etc/ufw/ufw.conf`. If it says `ENABLED=no`, the host is
relying only on Caddy's private-IP filter. Enable UFW as below for defence in
depth.

Inspect the rules first. Remove any broad `22`, `3000`, `443` or `8443` rules
by number, then apply the scoped rules:

```bash
LAN_IF=$(ip route get 1.1.1.1 | awk '{for (i=1;i<=NF;i++) if ($i=="dev") {print $(i+1); exit}}')
LAN_CIDR=$(ip -4 route show dev "$LAN_IF" scope link | awk '$1 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\/[0-9]+$/ {print $1; exit}')
HOTSPOT_CIDR=10.42.0.0/24

sudo ufw default deny incoming
sudo ufw default allow outgoing

sudo ufw allow from "$LAN_CIDR" to any port 3000 proto tcp comment 'CoveNet LAN'
sudo ufw allow from "$LAN_CIDR" to any port 3000 proto udp comment 'CoveNet LAN'
sudo ufw allow from "$HOTSPOT_CIDR" to any port 3000 proto tcp comment 'CoveNet hotspot'
sudo ufw allow from "$HOTSPOT_CIDR" to any port 3000 proto udp comment 'CoveNet hotspot'
sudo ufw allow in on tailscale0 to any port 3000 proto tcp comment 'CoveNet Tailscale'
sudo ufw allow in on tailscale0 to any port 3000 proto udp comment 'CoveNet Tailscale'

sudo ufw allow from "$LAN_CIDR" to any port 22 proto tcp comment 'SSH LAN'
sudo ufw allow in on tailscale0 to any port 22 proto tcp comment 'SSH Tailscale'

sudo ufw allow from "$LAN_CIDR" to any port 5353 proto udp comment 'CoveNet mDNS'
sudo ufw allow from "$HOTSPOT_CIDR" to any port 5353 proto udp comment 'CoveNet hotspot mDNS'
sudo ufw allow in on "$LAN_IF" to any port 67 proto udp comment 'CoveNet hotspot DHCP'
sudo ufw allow from "$HOTSPOT_CIDR" to any port 53 proto udp comment 'CoveNet hotspot DNS'
sudo ufw allow from "$HOTSPOT_CIDR" to any port 53 proto tcp comment 'CoveNet hotspot DNS'

sudo ufw enable
```

If the LAN has a global IPv6 prefix, repeat the `3000`, SSH and mDNS rules with
that prefix. Do not open SSH on the hotspot. UFW prints separate IPv4/IPv6 rules,
and port 3000 has both TCP and UDP (HTTP/3), so several `3000` lines are expected;
they are not duplicates.

For faster Tailscale direct connections (optional):

```bash
sudo ufw allow 41641/udp comment 'Tailscale direct'
```

The installed host currently keeps a broad VirtualBox rule
(`allow in on vboxnet0`). That lets any VM on the host-only network reach every
host port, including Caddy on `3000` and SSH. If VMs are trusted this is
acceptable; otherwise restrict it to `3000`/`22` or remove it. The interface is
not present when VirtualBox is not running.

The installed host currently has **no LAN IPv6 UFW rules** (only Tailscale and
hotspot IPv6). If `HOST.local` resolves to IPv6 on a phone, add the current
prefix or use the IPv4/Tailscale URL. Also update `LAN_IPV6_PREFIX` in the
`cove-caddy` unit; a stale prefix makes Caddy return `404` for LAN IPv6 clients.

Do not forward port 3000 from the internet. Confirm the result with:

```bash
sudo ufw status numbered
ss -ltnp | grep -E ':3000|:22'
```

### Hotspot

The in-app hotspot is documented in the [Admin guide](ADMIN_GUIDE.md#offline-hotspot).
It uses the single Wi-Fi radio in AP mode, so the laptop loses its normal Wi-Fi
and internet while the hotspot is active. The helper needs a one-time install:

```bash
sudo ./scripts/install-hotspot.sh
```

## Backups

<p align="center">
  <img src="assets/storage-backup.svg" alt="CoveNet storage and backup layout" width="100%">
</p>

`scripts/backup.sh` makes hardlink snapshots of `STORAGE_ROOT`, a consistent
SQLite copy of `data/app.db`, and keeps the last 14 runs. It runs daily at 03:30
through `fileshare-backup.timer`.

The destination is configured in
`~/.config/systemd/user/fileshare-backup.service`:

```ini
Environment=BACKUP_DEST=/srv/cove/backups
```

The installed host currently uses `BACKUP_DEST=/mnt/cove-backup/Cove`. Keep
snapshot directories `700`; the backup contains private files.

Each snapshot also includes `.env.local`, `deploy/Caddyfile`, `~/.cloudflared` and
the Caddy data directory under `config/<stamp>/` (mode 700/600). Set
`RESTIC_REPOSITORY` + `RESTIC_PASSWORD_FILE` (run `restic init` once) to push an
encrypted off-site copy.

Retention sorts snapshots by the timestamp in the directory name, because
`rsync -a` preserves the source root's mtime. The script also verifies the new
snapshot and that `files/latest` resolves before reporting success.

The current destination is the **same LUKS-encrypted volume** as `/home` by
default; it protects against accidental deletion but not disk loss. To use a USB
pendrive instead, run the destructive helper once (it erases the whole device):

```bash
sudo ./scripts/setup-backup-drive.sh /dev/sdX
```

It creates an ext4 filesystem labeled `COVE_BACKUP`, mounts it at
`/mnt/cove-backup`, adds a `nofail` fstab entry, points the backup unit there and
sets `BACKUP_REQUIRE_MOUNT=1` so a missing drive aborts instead of writing to the
root disk. To auto-mount it on access (instead of manually after each replug):

```bash
sudo ./scripts/make-backup-automount.sh
```

This switches the fstab entry to `x-systemd.automount`, keeps ownership with the
login user, and starts the automount unit. The drive is **not encrypted**; use
LUKS if it leaves your control.
Unplugging it makes the timer skip; the health timer then reports a stale backup.

Verify a backup without copying the whole library:

```bash
BACKUP_DEST=$HOME/Backups/Cove ./scripts/restore-drill.sh
```

It checks the latest symlink, restores the database to a temp file, runs
`PRAGMA integrity_check`, counts the snapshot and reads a sample of files. Use
`RESTORE_FULL=1 RESTORE_DIR=/path ./scripts/restore-drill.sh` for a full copy.

Check backups:

```bash
systemctl --user list-timers fileshare-backup.timer
journalctl --user -u fileshare-backup -n 50 --no-pager
ls -la $HOME/Backups/Cove
test -e $HOME/Backups/Cove/last-backup.txt && cat $HOME/Backups/Cove/last-backup.txt
find $HOME/Backups/Cove -type d -exec chmod 700 {} +
```

A healthy run has a `last-backup.txt` younger than two days and a
`files/latest` directory that resolves.

### Restore outline

1. Stop the app: `systemctl --user stop fileshare cove-caddy`.
2. Restore the desired `files/<timestamp>/` snapshot to `STORAGE_ROOT`.
3. Restore the matching `db/app-<timestamp>.db` to `data/app.db`.
4. Restore `.env.local` and permissions (`data/` 700, database 600,
   `.env.local` 600).
5. Restore Caddy TLS data and `~/.cloudflared/` (or re-issue the certificate and
   recreate the tunnel), then start `fileshare`, `cove-caddy` and
   `cloudflared-cove`.
6. Verify login, Public/Private browsing, a video and a public link.

The certificate and tunnel credentials live outside the backup; keep a separate
encrypted copy or regenerate them with `./deploy/issue-cert.sh` and the tunnel
dashboard.

The certificate lives outside the backup; regenerate it with
`./deploy/issue-cert.sh` if the machine changes.

## Cloudflare

The public hostname is proxied through Cloudflare Tunnel; the origin only listens
on `127.0.0.1:3100` and UFW blocks direct public access.

Verified on 2026-12-14 with a scoped API token:

- SSL mode strict, TLS 1.2+, Always Use HTTPS, Browser Integrity Check on;
- Bot Fight Mode on, JS detections on, AI bot/crawler/training protections off;
- zone rulesets present: `Cove managed rules` (`http_request_firewall_managed`),
  `Cove cache bypass` (`http_request_cache_settings`), `Cove login rate limit`
  (`http_ratelimit`), plus the managed Cloudflare/DDoS rulesets;
- a login burst from the edge still returns `429`.

The token can list rulesets and read Bot Fight Mode but not ruleset entrypoint
contents (`request is not authorized`), so rule expressions were last checked in
the dashboard. Review them there after any plan or ruleset change. The legacy
`Portfolio bot protection` and `Portfolio origin secret` rules target
`example.com`, not the Cove hostname, and can be left alone.

`__Host-` cookies, `Clear-Site-Data` on logout and `no-store` media are app-side;
Cloudflare cache rules must not cache `/api/`, `/s/` or authenticated pages.

## Updates

The safe path is:

```bash
./scripts/update.sh
```

It refuses to run with local changes, backs up `data/app.db`, pulls with
`--ff-only`, runs `npm ci`, builds before replacing the running app, restarts the
services, checks `/api/health`, and automatically rolls the checkout and build
back on failure. `./scripts/update.sh --check` shows pending commits without
changing anything.

If your clone predates the 2026-12-14 history cleanup and `git pull` reports
divergent history, align a clean checkout with:

```bash
git fetch origin
git reset --hard origin/main
```

`update.sh` does this automatically when the checkout has no local commits of its
own.

Manual update, if you need to inspect each step:

```bash
git pull --ff-only
npm ci
./scripts/deploy.sh
npm audit
```

Read the diff before replacing a live build. After an update, verify the login,
Public and Private spaces, uploads, video playback, subtitle tracks and PDF
preview.

Rollback: `git revert <bad-commit>` (or `git checkout <previous-commit> -- .`),
`npm ci`, then `./scripts/deploy.sh`. Keep the previous database backup; schema
changes are additive but downgrading the app may ignore newer columns.

If setup or an update goes wrong, run `./scripts/doctor.sh` first; it checks
binaries, `.env.local`, storage permissions, the build, ports, services, backup
freshness and disk space without modifying anything.

## Troubleshooting

| Symptom | Check |
|---|---|
| Browser warning | CA not trusted on that device; install `/cove-ca.crt` |
| `http://` does not load the app | It should return 308; if not, Caddy is down or another process owns 3000 |
| `502 Bad Gateway` | `fileshare` is down or still building; check `systemctl --user status fileshare` |
| `400 Bad Request` | A client sent malformed plain HTTP to the TLS port; use `https://` |
| Login redirects back to login | Use HTTPS, clear the old `http://` tab, check the clock and cookie settings |
| `HOST.local` points to an unreachable address | Use the current LAN IP; check mDNS/multicast |
| Certificate mismatch after network change | Re-run `./deploy/issue-cert.sh` |
| Port 3000 already in use | `ss -ltnp \| grep 3000`; remove the legacy system unit if present |
| Hotspot has no URL | Install the helper, check `dnsmasq`, and start it from the admin page |
| Tailscale unreachable | `tailscale status`, UFW rule on `tailscale0`, install the CA on the client |
| Video does not start | Check `journalctl --user -u fileshare` and ffmpeg availability |
| HEIC/HEIF thumbnails or previews missing | ImageMagick needs its HEIC delegate: `sudo pacman -S libheif`, then restart `fileshare`. Verify with `magick identify photo.HEIC` |
| Disk filling up | Admin → Run cleanup (also clears media caches); inspect `data/hls`, `data/trash` and uploads |

Useful logs:

```bash
journalctl --user -u fileshare -f
journalctl --user -u cove-caddy -f
```

## Security

CoveNet is for a trusted private network. The threat model, accepted risks and
remaining actions are in [Security](../SECURITY.md) and
[the audit](../SECURITY_AUDIT.md). Important operational items:

- restrict SSH and use keys;
- run the app as a dedicated user rather than the login user when feasible;
- scan untrusted media or do not upload/execute untrusted binaries;
- use an external, encrypted backup destination;
- enable 2FA for admins;
- keep dependencies and media parsers updated.
