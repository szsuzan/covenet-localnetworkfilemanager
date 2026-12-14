# Security model

CoveNet is designed for a **trusted private network** with a small number of known users.
The installed host exposes the app, login, APIs and public link pages on
`https://cove.example.com` through a Cloudflare Tunnel. Cloudflare
terminates public TLS and applies WAF, Bot Fight Mode and rate limits; direct
public origin ports stay blocked by UFW. CoveNet still enforces its own login,
session and file authorization for every request.

> The sections below describe the current posture. See
> [SECURITY_AUDIT.md](SECURITY_AUDIT.md) for the historical test matrix.
>
> **Current deployment: HTTPS on port 3000.** Caddy terminates TLS and proxies
> to Next on `127.0.0.1:3100`. Plain `http://` is redirected to HTTPS with a
> `308` before any app content is served. Each client must trust the local CA
> (`/cove-ca.crt`) once.

<p align="center">
  <img src="docs/assets/trust-boundaries.svg" alt="CoveNet trust boundaries" width="100%">
</p>

## What is protected

| Area | Control |
|---|---|
| Transport | Public TLS at Cloudflare; LAN TLS on port 3000 from Caddy's internal CA; plain HTTP gets a `308`; Next listens only on loopback `3100`; Cloudflare tunnel points at `127.0.0.1:3100`; direct public origin blocked by UFW |
| Sessions | `__Host-cove` cookie: `Secure`, `HttpOnly`, `SameSite=Lax`; SHA-256 token hashes, 30-day absolute + 7-day idle expiry, 10-session cap, revoke-all |
| Passwords | bcrypt cost 12, minimum 8 chars with 3 character classes, no username, small common-password blocklist, forced change of the seeded default |
| Login | Generic errors, dummy-hash timing equalisation, persisted throttling (10 per account+IP, 30 per account, 40 per IP), 15-minute lock, plus Cloudflare edge rate limits |
| Second factor | Optional TOTP (SHA-1, 6 digits, 30 s, ±1 window), QR/secret setup, admin reset, and hashed one-time recovery codes. Setup requires the current password (and a current code when already enabled); the new secret stays pending until verified, then all sessions are revoked. Login codes are single-use per time-step. Enable it for every admin and verify in the Admin user list |
| Session cache | `__Host-cove` is HttpOnly/Secure/SameSite=Lax; authenticated metadata JSON (`/api/files`, `/api/albums`, `/api/live`) is `private, no-store`. Versioned private media is cached to keep browsing fast (`/api/stream` 1 day; thumbnails/previews 1 year immutable); logout, password and 2FA changes send `Clear-Site-Data: "cache"` |
| Abuse limits | Login throttling plus in-memory per-user windows on edit renders, upload starts/chunks, HLS starts, search, duplicate scans and share-target saves; sharp renders run with a 2-slot limiter |
| Search cache | Per-user metadata cache (60 s) avoids rescanning the whole library on every keystroke; mutations clear it. Search still re-checks space ownership when building the cache |
| CSRF | SameSite=Lax plus `Origin`/`Sec-Fetch-Site` validation on every mutation |
| Browser | CSP `connect-src 'self'`, nosniff, SAMEORIGIN framing, `strict-origin-when-cross-origin` referrer, HSTS, Permissions-Policy, COOP/CORP, no `X-Powered-By` |
| Public exposure | Cloudflare Tunnel serves the whole hostname (login, APIs, `/s/*` links); Cloudflare WAF, Bot Fight Mode and rate limits sit in front; direct origin ports blocked by UFW |
| Analytics | None. No visitor tracking, third-party scripts or outbound analytics requests |
| Files | Canonicalised paths plus realpath checks inside the storage root (symlink escape blocked), chunk and total-size caps |
| Stored XSS | SVG/HTML/XML/JS/CSS served as `application/octet-stream` with `Content-Disposition: attachment` |
| Archives | ZIP walker refuses symlinks, so it cannot follow links outside the space |
| Authorisation | Every API re-checks the session and per-space access; Private paths map to the owner, while read-only shares are checked against explicit grants |
| File deletion | Public items can be deleted only by their creator or an admin (`public_owners`); Private items only by the owner; legacy Public items without an owner record are admin-only. Empty trash is admin-only |
| Sharing | Private folders can be shared read-only with selected active users; recipients can stream/preview/download but cannot copy, write or re-share, and owner rename/move/delete revokes the grant |
| Read-only accounts | `can_upload=0` blocks file mutations, uploads and trash restore/delete at the API and hides the controls |
| Public links | 256-bit bearer links for files and folders, 1 hour to 7 days. Tokens are stored as SHA-256 hashes; paths are re-resolved inside the linked root with traversal and symlink checks. File previews are inline only for a safe extension allowlist (plus MOV video), downloads are forced attachments, and folder listings/ZIPs skip hidden files and symlinks. Pages are `no-store` and `noindex`; disabling the owner, renaming/moving/deleting the item or expiry revokes access |
| Albums | Virtual collections with per-user owner/member access. Album media paths re-check membership; Private/Public items resolve through the item creator, while `shared/` items are re-resolved against the **viewer's own** folder grant so an album cannot re-share a read-only folder. Each member's identical virtual path is stored separately; removing an item never deletes the file |
| Photo edits | Non-destructive recipes are writable only for files the user can modify: own Private files and Public files they own (admins: any Public file). Read-only accounts and read-only share recipients are refused. Recipes are `no-store` in the viewer |
| Audit | Logins, failures, uploads, deletes/restores, admin changes, password and 2FA events |

## Residual risks (accepted)

1. **Local CA onboarding (LAN).** LAN devices see a certificate warning until
   they install `cove-ca.crt` as a trusted root. HSTS is sent with
   `max-age=15552000`; the public hostname uses a valid Cloudflare certificate,
   so it is unaffected. A user who clicks through the LAN warning is exposed to
   LAN interception.
2. **The LAN TLS certificate is static.** It is valid for 397 days and must be
   refreshed with `./deploy/issue-cert.sh` before expiry, or after a LAN/Tailscale
   IP change. Caddy's root CA is valid until 2036.
3. **Admin can reset passwords and 2FA**, and therefore can sign in as any user.
   This is inherent to a single-admin system; private folders are private from other
   *users*, not from the server operator.
4. **The app runs as the service user `sz`**, which is in `docker`, `disk`,
   `wheel` and `wireshark`. A code-execution bug in Next.js, ffmpeg, ImageMagick
   or PDF.js can therefore escalate to host root (docker group) and read raw
   disks. A dedicated `cove` user with a hardened systemd unit is the top
   operational hardening item.
5. **Shell/root access to the machine reads everything** under `STORAGE_ROOT`.
   Privacy is enforced by the app, not the OS.
6. **CSP allows `'unsafe-inline'` for scripts/styles** because Next.js injects inline
   bootstrap code. External scripts and objects are still blocked; all user content is
   escaped or forced to download.
7. **Full-disk encryption is enabled** (LUKS on the root volume). The app does not
   add per-file encryption; a running host or the service user can read files.
8. **No malware scanning.** Uploads are stored as-is; do not run untrusted binaries.
9. **Sharing is read-only and application-level.** Private folders can be
   granted to named users; recipients can download/copy content, and root can
   still read the underlying files. There are no write grants.
10. **SSH is still password-authenticated.** UFW scopes 22 to the LAN and
    Tailscale; use keys before exposing the machine. See
    [Operations](docs/OPERATIONS.md#firewall).
11. **Backups are still local by default.** The script now includes `.env.local`,
    Caddy and tunnel config and can push an encrypted restic repository, but no
    off-site target is configured yet. Run the restore drill
    (`scripts/restore-drill.sh`) periodically.
12. **Quotas exist but default to unlimited.** Set `DEFAULT_USER_QUOTA_GB` or a
    per-user quota to stop one account filling the disk.
13. **Temporary links are bearer tokens.** Anyone who obtains the URL can view
    or download the linked file or folder until it expires. Treat the link as
    sensitive; link pages are `no-store`/`noindex`, but the URL itself is enough.
14. **The admin account must have TOTP enabled.** `site-admin` is the only admin and
    has TOTP enabled; public login is additionally protected by app throttling
    and Cloudflare rate limits.
15. **Sessions are bearer cookies.** `__Host-cove` is HttpOnly/Secure/SameSite,
    sessions expire and are revoked on password/2FA changes, and logout sends
    `Clear-Site-Data: "cache"`; any stolen cookie is still valid until it expires.
16. **Private media cache survives an unclean exit.** Versioned media may remain
    in a browser cache if the tab is closed or killed without signing out; logout
    and password/2FA changes send `Clear-Site-Data: "cache"`. Use a private
    window on shared machines.
17. **Regression tests and CI are not yet present.** Security fixes are verified
    manually; a smoke suite is the main engineering gap.

## Certificates

- `deploy/Caddyfile` serves `https://:3000` with a static certificate and proxies
  to `127.0.0.1:3100`.
- The public hostname `cove.example.com` is served by Cloudflare; the
  certificate at the edge is managed automatically and the origin is reached
  through `cloudflared`, so no public certificate is installed on the host.
- `deploy/issue-cert.sh` signs a 397-day leaf with Caddy's local root CA. SANs:
  `HOST.local`, `localhost`, `127.0.0.1`, `10.42.0.1`, the current LAN IP, the
  Tailscale IP and the MagicDNS name.
- The script copies the root CA to `public/cove-ca.crt` and restarts Caddy.
- Browsers need the root CA once for the LAN host. Keep the root CA private key
  on the server.

## Operational checklist

- [ ] Install the CoveNet CA on every LAN client before using it
- [x] Enable 2FA for every admin (`site-admin`); setup now requires the current password
- [ ] Re-run `./deploy/issue-cert.sh` after an IP change and before it expires
- [ ] Restrict SSH to the LAN/Tailscale and use keys
- [ ] Point `BACKUP_DEST` at an external, ideally encrypted, destination and run a restore drill
- [ ] Keep the OS, Node, ffmpeg, ImageMagick and npm dependencies updated (`npm audit`)
- [ ] Keep UFW enabled; do not expose port 3000 to the internet
- [ ] Cloudflare tunnel: keep the ingress pointed at `127.0.0.1:3100`, review WAF/managed rules and rate limits, and consider Cloudflare Access for `/admin`
- [ ] Verify `files/latest` after each backup run and keep one off-disk copy
- [ ] Review the audit log after adding users or changing roles
- [ ] Run the app as a dedicated, unprivileged user with a hardened systemd unit
- [x] Health endpoint and a 30-minute systemd health timer (app, backup freshness, disk)
- [ ] Add regression tests/CI

## Reporting

If you find a vulnerability, do not open a public issue with exploit details.
Contact the machine owner directly.
