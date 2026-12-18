<p align="center">
  <img src="public/covenet-logo.png" alt="CoveNet" width="180">
</p>

# CoveNet

Private file and media server for a trusted LAN. Upload, browse, stream and share
files between accounts — with per-user private storage, two-factor auth and audit
logging.

```
Next.js 16 · SQLite · local filesystem · ffmpeg · sharp
```

Source: <https://github.com/szsuzan/covenet-localnetworkfilemanager>

## Quick start

On a Linux machine with Node.js 20+ and Caddy:

```bash
git clone https://github.com/szsuzan/covenet-localnetworkfilemanager.git cove
cd cove
./scripts/setup.sh
```

The setup script checks dependencies, asks for the storage folder and admin
password, writes `.env.local`, builds, installs the systemd user services and
issues the local TLS certificate. Then open `https://HOST.local:3000` and trust
`/cove-ca.crt` once per device.

For a local dev instance instead:

```bash
./scripts/setup.sh --dev
npm run dev        # http://127.0.0.1:3101
```

Update later with:

```bash
./scripts/update.sh
```

It backs up the database, builds before replacing the running app, restarts the
services, checks health and rolls back automatically if the build or health check
fails. Diagnose problems with `./scripts/doctor.sh`.

Detailed manual steps, TLS, firewall, Tailscale and backups are in
[Operations](docs/OPERATIONS.md).

## Preview

<p align="center">
  <img src="docs/assets/login.png" alt="CoveNet sign-in screen" width="760">
</p>

## Architecture

<p align="center">
  <img src="docs/assets/architecture.svg" alt="CoveNet architecture diagram" width="100%">
</p>

A browser reaches **Caddy on port 3000**. Caddy terminates TLS, redirects plain
HTTP, and proxies to **Next.js on loopback port 3100**. The app reads original
files from `FileShare` and keeps SQLite, uploads, trash and media caches under
`data/`. Tailscale and the optional hotspot reach the same port.

See [trust boundaries](docs/assets/trust-boundaries.svg) and
[storage/backup layout](docs/assets/storage-backup.svg).

## Documentation

- [User guide](docs/USER_GUIDE.md) — sign in, spaces, uploads, viewers, trash
- [Admin guide](docs/ADMIN_GUIDE.md) — users, permissions, cleanup, hotspot
- [Operations](docs/OPERATIONS.md) — install, services, certificates, backups, troubleshooting
- [Development](docs/DEVELOPMENT.md) — code map, request flow, verification
- [Security model](SECURITY.md) and [security audit](SECURITY_AUDIT.md)
- Diagrams: [architecture](docs/assets/architecture.svg), [trust boundaries](docs/assets/trust-boundaries.svg), [storage and backups](docs/assets/storage-backup.svg)

## Access

- **https://HOST.local:3000** (mDNS — follows IP changes on the same LAN)
- Current LAN address: **https://LAN-IP:3000**
- Public: **https://cove.example.com** (Cloudflare Tunnel: app login,
  APIs and `/s/<token>` links). Direct public IP/SSH stays blocked by UFW.
- Port 3000 serves **HTTPS**; plain `http://` gets a `308` redirect to the same
  URL over HTTPS. UFW allows 3000 from `LAN-SUBNET`, `tailscale0` and the
  hotspot subnet. The manual UFW commands are in
  [Operations](docs/OPERATIONS.md#firewall).

### First time on each device

CoveNet uses a local certificate authority (Caddy internal CA). On the first visit
the browser will warn; continue to the login page and click **Install the CoveNet
certificate** (`/cove-ca.crt`). Trust it as a root/CA, then reload. The
certificate covers `HOST.local`, the current LAN IP, the hotspot IP
`10.42.0.1`, the Tailscale IP and the MagicDNS name.

After a LAN or Tailscale IP change, re-run:

```bash
./deploy/issue-cert.sh
```

It refreshes the certificate and CA download. It also restarts Caddy.

### Changing networks

`HOST.local` is advertised by Avahi and points at whatever address the machine has,
so it keeps working when DHCP hands out a new IP. It needs multicast/mDNS to be
allowed on the network (most home/office Wi-Fi allows it; guest Wi-Fi and
client-isolated networks often do not). The stable URL is `HOST.local`; the IP is
only a fallback.

- If you reserve an address on the router, reserve the laptop’s **current**
  address for its MAC. Re-run `./deploy/issue-cert.sh` if that address changes.

### Remote access with Tailscale (any network)

Tailscale gives the machine a stable `100.x.y.z` address and a MagicDNS name that
work from any network, without exposing CoveNet to the internet.

```bash
sudo tailscale up
sudo tailscale set --operator="$USER"
sudo ufw allow in on tailscale0 to any port 3000 proto tcp comment 'CoveNet Tailscale'
sudo ufw allow in on tailscale0 to any port 3000 proto udp comment 'CoveNet Tailscale'
```

Use:

- `https://TAILSCALE-IP:3000` or
- `https://HOST.TAILNET.ts.net:3000`

Install the CoveNet CA on the remote device once (same `/cove-ca.crt` link).
Traffic is encrypted by both WireGuard and CoveNet TLS. Port 3000 is the only
inbound port.

Get the name/IP with:

```bash
tailscale status
tailscale ip -4
```

### No Wi-Fi: run a hotspot

<p align="center">
  <img src="docs/assets/hotspot-feature.png" alt="CoveNet offline hotspot and QR sharing" width="100%">
</p>

**No Wi-Fi at home? Use the CoveNet hotspot and QR codes to share easily.** The
laptop creates a local Wi-Fi network; phones join it, scan the QR, and open
CoveNet without a router or internet connection. CoveNet keeps running when the
network disappears; only the address changes.

**Option A — use the laptop as the hotspot (with in-app QR sharing)**

Install the helper once (needs internet for `dnsmasq`):

```bash
sudo ./scripts/install-hotspot.sh
```

Then in **Admin → Offline hotspot**:

1. Choose an SSID and password
2. Click **Start hotspot**
3. Scan **1 · Join Wi-Fi**, then **2 · Open CoveNet**

Starting it disconnects the laptop from its current Wi-Fi, so open the admin
page on the laptop at `https://127.0.0.1:3000` first (the certificate includes
`127.0.0.1`). The Start button is disabled on non-local addresses because the
request would be cut off when Wi-Fi changes.

The laptop has one Wi-Fi radio, so **the laptop loses its normal Wi-Fi/internet
while the hotspot is running**. The hotspot is local-only. If you need internet
on the laptop too, use Ethernet or a second Wi-Fi adapter as the upstream.

No internet is needed — the hotspot is just a local network. Phones may warn
“no internet” or try to switch to mobile data; keep them connected. The QR URL
is `https://10.42.0.1:3000`; on a new phone, bypass the certificate warning once
and install the CoveNet CA from the login page. `HOST.local` may also work if the
client supports mDNS.

**Option B — use your phone’s hotspot**

Turn on the phone hotspot and connect the laptop to it. Then:

```bash
ip -4 addr show WIFI-INTERFACE          # find the laptop's hotspot IP/subnet
sudo ufw allow from <subnet>/24 to any port 3000 proto tcp comment 'CoveNet hotspot'
```

Open `https://<laptop-hotspot-ip>:3000` from the phone or any other device on
that hotspot (trust the CoveNet CA once). Common subnets are `192.168.43.0/24`
(Android) and `172.20.10.0/28` (iPhone); the generated certificate covers only
the laptop’s own `10.42.0.1` hotspot, so re-run `./deploy/issue-cert.sh` if you
use a different subnet.

**Notes**

- Tailscale needs internet; with no internet, use the hotspot IP instead.
- With no network at all, CoveNet still works on the laptop itself at
  `https://127.0.0.1:3000`.

TLS is terminated by Caddy on port 3000; Next listens only on
`127.0.0.1:3100`. See [SECURITY.md](SECURITY.md) for the certificate model.

## First login

The initial admin account is `admin`. On a fresh database, sign in with the
password from `ADMIN_PASSWORD` and change it when prompted. New passwords require
at least 8 characters and 3 of: lowercase, uppercase, numbers, symbols.

## Features

- Public space (everyone) and per-user Private space (owner only)
- Share a Private folder read-only with selected users through **Shared with me**
- Temporary links for files and folders that expire after 1 hour, 24 hours or 7 days; files can be viewed or streamed, folders browsed with thumbnails and downloaded as ZIP; QR code and an **Active links** page
- Public links opened inside Messenger/WhatsApp/Instagram/etc. get a full-screen **Open in default browser** gate
- Grid/list browsing, breadcrumbs, filename search with type/date filters, recent uploads, favorites
- Continue watching row on the home page (editable, with Clear all) and saved resume position per account
- **Timeline** view grouped by EXIF capture date, with month jump chips, “On this day”, and an EXIF details panel in the photo viewer
- **Albums**: create collections of photos/videos without copying files; add selected media from Files
- Share albums read-only with selected users, with per-member permission to add their own media
- Non-destructive photo adjustments (rotate, straighten, brightness, crop presets) for files you own; edited thumbnails and timeline tiles reflect the saved recipe; Live Photo playback when a HEIC has a paired MOV, with the paired MOV hidden from listings
- One-time recovery codes for 2FA, generated on enable and regenerable from Account security
- Installable PWA with an Android share target that saves shared photos/videos to Private/Shared
- Sidecar subtitles (`.srt`/`.vtt`) for videos, converted to WebVTT on the fly
- Multi-select, bulk ZIP download, folder download as ZIP, move/copy/paste, bulk delete
- Drag-and-drop, whole-folder and phone-camera uploads; pause/resume/cancel
- Delete to trash with restore and automatic purge after 30 days; only an admin can empty the whole trash
- Public files can be deleted by their creator or an admin; legacy Public files are admin-only; Private files are owner-only
- Edit your profile: display name, short bio and avatar
- Image, folder and PDF thumbnails with responsive 240/480/960 sizes, pre-warmed on upload; image lightbox with swipe between photos and videos; videos autoplay and stream with resume position
- Long folders load in pages and auto-load as you scroll; the API also supports `limit`/`offset`
- Search results are cached per user for a minute, so typing does not rescan the whole library
- Automatic HLS transcoding for MKV/HEVC/AVI and other non-native formats
- Audio, PDF and text preview
- Admin: users, roles, upload permission, per-user storage quota, reset password/2FA, storage dashboard,
  cleanup, audit log, duplicate-file report with keep/delete action
- Duplicate-file detection by SHA-256 with an admin report, wasted-space totals and a daily background scan
- Dark and light themes; responsive layouts and bottom navigation on phones;
  keyboard shortcuts (`/` search, `Ctrl+A` select all, `Delete`, `Esc`)

## Security

See [SECURITY.md](SECURITY.md) for the threat model, and
[SECURITY_AUDIT.md](SECURITY_AUDIT.md) for the historical audit, test matrix and
remaining actions (see the 2026-12-13 update at the end for current status). Summary:

- HTTPS on port 3000 (Caddy internal CA); Next is loopback-only on `3100`
- Public hostname is served through a Cloudflare Tunnel; direct public origin ports stay blocked by UFW
- Session cookie `__Host-cove`, `Secure`, `HttpOnly`, `SameSite=Lax`; tokens stored hashed
- 30-day absolute / 7-day idle sessions, max 10 per user, revoke-all
- bcrypt (cost 12), password policy, forced change of the default password
- Persisted login throttling (10 per account+IP, 30 per account, 40 per IP) plus Cloudflare edge rate limits
- Optional TOTP two-factor authentication with QR setup; enable it for every admin
- CSRF protection via Origin + `Sec-Fetch-Site` checks on every mutation
- Strict security headers and CSP; `X-Frame-Options`, `nosniff`, `strict-origin-when-cross-origin` referrer, HSTS
- Path-traversal and symlink-escape guard on every file operation; private folders isolated per user, including shared-folder symlink roots
- Private folders can be shared read-only with named users; recipients cannot copy, write or re-share
- `Can upload` off makes an account read-only at the API and in the UI
- Optional temporary links for files and folders with a 1-hour, 24-hour or 7-day expiry; 256-bit tokens are stored hashed and can be revoked
- Public links are served from the same Cloudflare hostname as the app; link pages are `no-store` and `noindex`
- HLS transcodes are access-checked per user and revalidate the source path, so revoked shares stop playback
- SVG/HTML/XML/JS forced to download (no stored XSS); ZIP skips symlinks and caps file/depth counts
- Upload chunk, request-body and free-space caps; empty files are supported
- Audit log of logins, uploads, deletes, admin actions and password/2FA changes
- No analytics or third-party requests; CSP `connect-src 'self'`
- Next.js is pinned and audited (`npm audit --omit=dev` = 0)

## Storage

`STORAGE_ROOT` is set in `.env.local`; the example below uses `/srv/cove/files`:

```
Public/                 visible to every signed-in user
Private/<username>/     visible only to that user
```

App data lives in `data/`:

```
app.db      users, sessions, favorites, watch progress, public-file owners,
            audit log, login throttle
avatars/    uploaded profile photos (WebP)
uploads/    in-progress chunked uploads
thumbs/     thumbnail cache
previews/   converted HEIC/TIFF preview cache
hls/        transcoded video cache
trash/      deleted items (30-day retention)
```

The filesystem is the source of truth. Hidden entries and symlinks are never listed.

## Configuration (`.env.local`)

```ini
STORAGE_ROOT=/srv/cove/files
ADMIN_USERNAME=admin
ADMIN_PASSWORD=change-me-before-first-start
COOKIE_SECURE=1          # Secure __Host- cookie; requires HTTPS
TRUST_PROXY=1            # Caddy overwrites X-Forwarded-For
SESSION_IDLE_DAYS=7
MAX_UPLOAD_GB=200
PUBLIC_LINK_ORIGIN=https://cove.example.com

TRANSCODE_CONCURRENCY=2
THUMB_CONCURRENCY_IMAGES=4
THUMB_CONCURRENCY_VIDEOS=2

UPLOAD_STALE_HOURS=24
TRASH_RETENTION_DAYS=30
HLS_RETENTION_DAYS=7
HLS_MAX_GB=10
THUMB_RETENTION_DAYS=90
THUMB_MAX_GB=2
CLEANUP_INTERVAL_HOURS=6
```

`PUBLIC_LINK_ORIGIN` is optional. When set, every temporary link uses this host,
so links keep working when the laptop changes networks. Use a host that
resolves from the recipient's device and matches the TLS certificate — the
installed host uses `https://cove.example.com`. Without it, links use
the hostname you browse with; raw IPs and `localhost` are unstable and warned
about in the dialog.

`TRUST_PROXY=1` makes the app read the client IP from Caddy's overwritten
`X-Forwarded-For` on the LAN and from Cloudflare's `cf-connecting-ip` on the
tunnel; Caddy strips client-supplied `Cf-Connecting-Ip` so a LAN client cannot
spoof it.

Cleanup runs every 6 hours and on the first page load. Admins can trigger it
immediately with **Run cleanup**; the admin action also clears the video,
thumbnail and preview caches. The scheduled run only applies retention limits.

## Services

The app runs as user-level units: `fileshare` (Next on `127.0.0.1:3100`),
`cove-caddy` (TLS on `0.0.0.0:3000`) and, when public links/login are enabled,
`cloudflared-cove` (Cloudflare Tunnel). They are enabled at boot; linger is on for
the service user. Only these user units should run; remove any legacy system unit.

```bash
systemctl --user status fileshare cove-caddy cloudflared-cove
./scripts/deploy.sh                       # build + restart the app
systemctl --user restart cove-caddy       # after changing the certificate
systemctl --user restart cloudflared-cove # after changing tunnel ingress
```

The backup timer is also user-level and active:

```bash
systemctl --user list-timers fileshare-backup.timer
journalctl --user -u fileshare-backup -n 20
```


## Backups

`scripts/backup.sh` writes hardlink snapshots of the files plus a consistent SQLite
copy, keeps 14 runs, and runs daily at 03:30 via `fileshare-backup.timer`:

```
$HOME/Backups/Cove/          # installed host; configure BACKUP_DEST
├── files/<timestamp>/ + latest -> …
├── db/app-<timestamp>.db
└── last-backup.txt
```

The installed destination is on the **same LUKS-encrypted volume** as `/home`;
it protects against accidental deletion but not disk loss. Point `BACKUP_DEST` in
`~/.config/systemd/user/fileshare-backup.service` at an external/NAS mount for
real protection, then `systemctl --user daemon-reload && systemctl --user restart fileshare-backup.timer`.
The script backs up `STORAGE_ROOT` and the database only; keep `.env.local`,
`deploy/Caddyfile`, the Caddy TLS data and `~/.cloudflared/` in a separate
encrypted copy so a bare-metal restore is possible. Backups contain private
files; use an encrypted destination (e.g. restic) for off-site copies.

## Development

```bash
npm run dev            # http://127.0.0.1:3101, HTTP dev only
npm run typecheck
npm test
npm run build
```

Port 3000 belongs to Caddy in production. For dev, set `COOKIE_SECURE=0` in
`.env.local` (otherwise the `Secure` cookie is not sent over the HTTP dev
server). `npm start` listens on `127.0.0.1:3100`.

Key files:

```
lib/auth.ts        sessions, login, 2FA helpers
lib/security.ts    password policy, client IP
lib/loginGuard.ts  persisted login throttling
lib/totp.ts        TOTP generation/verification
lib/audit.ts       audit log writes
lib/paths.ts       Public/Private mapping + traversal guard
lib/mediaMeta.ts   EXIF/video metadata cache for the timeline and details panel
lib/hashes.ts      SHA-256 duplicate detection and scan
lib/owners.ts      Public file ownership for owner/admin deletion
lib/trash.ts       trash/restore/purge
lib/subs.ts        sidecar .srt/.vtt discovery and WebVTT conversion
lib/transcode.ts   HLS queue
lib/cleanup.ts     retention jobs
app/api/stream     range streaming + inline-content hardening
app/api/upload     chunked uploads
app/api/subs       private video subtitle tracks
app/s/[token]/subs public video subtitle tracks
components/        FileBrowser, Viewer, VideoPlayer, SecurityPanel, AdminPanel,
                   ProfilePanel, LinksPanel, InAppGate
deploy/Caddyfile      TLS reverse proxy
deploy/issue-cert.sh  refresh the CA-signed certificate (after IP changes)
scripts/backup.sh     hardlink snapshot backup
```

## License

MIT — see [LICENSE](LICENSE).
