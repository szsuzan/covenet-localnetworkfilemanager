# CoveNet development

This is a small self-hosted Next.js app. Keep changes direct, keep the existing
layers, and prefer deleting code over adding abstractions.

## Stack

| Layer | Choice |
|---|---|
| UI/API | Next.js 16 App Router, React 19, TypeScript |
| Database | SQLite through Node's built-in `node:sqlite` |
| Storage | Local filesystem; `Public/` and `Private/<username>/` |
| Video | `ffmpeg`/`ffprobe`, direct HTTP ranges, HLS for unsupported formats |
| Images | `sharp` + ImageMagick fallback (HEIC/TIFF) |
| PDF | `pdfjs-dist` with assets under `public/pdfjs/` |
| Auth | bcrypt, hashed session tokens, optional TOTP with single-use codes |
| TLS | Caddy on 3000 with a static local-CA certificate |
| Archives | `yazl` ZIP streaming |
| QR | `qrcode` |

## Local development

```bash
npm install
cp .env.example .env.local
```

For dev over HTTP:

```ini
COOKIE_SECURE=0
TRUST_PROXY=0
```

Run:

```bash
npm run dev       # http://127.0.0.1:3101
npm run typecheck
npm run build
```

`npm run start` listens on `127.0.0.1:3100`, matching the production unit. Port
3000 belongs to Caddy; do not start Next there. The dev server uses a separate
origin and does not go through Caddy, so HTTPS-specific behavior must be tested
against the live service.

## Layout

```
app/
  page.tsx, files/, login/, admin/, security/, trash/, links/, profile/, timeline/, albums/   pages
  api/auth/          login, logout, password, 2FA
  api/files/         list, create, rename, move, copy, delete
  api/upload/        chunked uploads
  api/stream/        range streaming and downloads
  api/hls/           HLS playlist/segments and transcode starts
  api/media/         media metadata
  api/thumb/, preview/   thumbnails and HEIC previews
  api/subs/          private sidecar subtitle tracks (SRT → WebVTT)
  api/zip/            streamed ZIP downloads
  api/trash/, favorites/, recent/, watch/, search/, home/
  api/health/        DB/storage readiness probe for the health timer
  api/timeline/      EXIF capture-date timeline (Public + Private + shared)
  api/meta/          EXIF/video metadata for the details panel
  api/albums/        virtual photo/video albums
  api/edits/, edit/  non-destructive photo adjustment recipes and rendering
  api/live/          paired MOV lookup for iPhone Live Photos
  api/admin/duplicates   SHA-256 duplicate report and scan
app/share/           PWA share-target upload (Android)
  api/shares/        read-only Private folder grants
  api/links/         expiring public file links, list/revoke all own links
  api/profile/       display name, bio, avatar
  api/avatar/[id]/   authenticated avatar images
  api/admin/          users, stats, audit, cleanup, hotspot
app/s/[token]/       public link page, view, thumb, download, subs, folder ZIP (no session)
components/
  FileBrowser.tsx    file list, uploads, bulk actions, shared space
  ShareDialog.tsx    choose users for a Private folder
  LinkDialog.tsx     create/revoke temporary links, QR code
  LinksPanel.tsx     all active links for the signed-in user
  TimelinePanel.tsx  EXIF timeline and On this day
  AlbumsPanel.tsx    virtual photo/video albums
  AlbumPicker.tsx    add selected files to an album
  ProfilePanel.tsx   editable profile + avatar upload
  Avatar.tsx         avatar or initial fallback
  InAppGate.tsx      blocking “open in browser” gate for in-app WebViews
  Viewer.tsx         chooses a viewer by file kind
  VideoPlayer.tsx    custom player, HLS, resume, sidecar subtitle tracks
  PhotoViewer.tsx    zoom/pan/slideshow
  PdfViewer.tsx      PDF.js canvas viewer
  AdminPanel.tsx     users, dashboard, hotspot
  SecurityPanel.tsx  password and 2FA
lib/
  auth.ts, security.ts, loginGuard.ts, totp.ts, audit.ts
  paths.ts           Public/Private/Shared paths + traversal/symlink guard
  mediaMeta.ts       EXIF/video capture date, camera and dimensions cache
  mediaIndex.ts      background EXIF/video pre-indexing for the timeline
  hashes.ts          SHA-256 duplicate detection and scan
  searchIndex.ts     per-user file metadata cache for fast search
  quota.ts           per-user Private-space quota checks
  rateLimit.ts       in-memory fixed-window limiter
  recovery.ts        hashed one-time 2FA recovery codes
  edits.ts           move/delete photo adjustment recipes
  owners.ts          Public file/folder ownership for owner-or-admin deletion
  shares.ts          share grants, recipients, revocation
  links.ts           temporary link tokens, expiry, folder path resolution
  linkOrigin.ts      stable hostname for generated links (PUBLIC_LINK_ORIGIN)
  linkStream.ts      public inline/attachment streaming with range support
  subs.ts            sidecar .srt/.vtt discovery and WebVTT conversion
  thumbs.ts          shared image/video/PDF thumbnail generation
  transcode.ts       HLS queue
  media.ts           ffprobe/ffmpeg helpers
  cleanup.ts, trash.ts, usage.ts, limits.ts
deploy/
  Caddyfile          TLS + HTTP redirect + reverse proxy
  issue-cert.sh      static cert from Caddy's local CA
  systemd-user/      fileshare, cove-caddy, backup timer
scripts/
  deploy.sh, backup.sh, install-hotspot.sh, cove-hotspot
```

## Request flow

- Caddy handles TLS on 3000 and proxies to Next on `127.0.0.1:3100`.
- Caddy's `http_redirect` listener wrapper returns `308 https://…` for plain
  HTTP on the TLS port.
- Auth is checked in route handlers and pages. Every mutation also checks
  `Origin`/`Sec-Fetch-Site` via `originOk`.
- `resolveUserPath` maps virtual paths (`public/...`, `private/...`,
  `shared/<owner>/...`) to disk and rejects traversal and symlink escapes. The
  shared namespace requires a matching read grant. Do not bypass it.
- Share writes are rejected in the files and upload routes; recipients never get
  mutation endpoints for a shared path.
- Temporary links live under `/s/<token>` and `/s/<token>/{view,thumb,download,zip,subs}`.
  They do not require a session. Only a SHA-256 hash of the token is stored;
  resolution re-checks the owner, expiry and confines the target to the linked
  file or folder root. Folder link pages render a thumbnail grid (folders use a
  cover found inside them). Generated URLs use `PUBLIC_LINK_ORIGIN` when configured
  so they survive IP/network changes; otherwise they use the browsing hostname.
  File previews use an inline-safe extension allowlist plus MOV video;
  thumbnails are generated by the shared `lib/thumbs.ts` with the existing
  concurrency limits. Downloads are forced attachments, and folder ZIPs skip
  hidden files and symlinks. Pages and file responses are `no-store`; video
  subtitle tracks are optional sidecar SRT/VTT files discovered by `lib/subs.ts`.
- In-app browsers are detected from the User-Agent on share pages and get a
  blocking `InAppGate` overlay. Android uses an `intent://` link; iOS opens a new
  window and also shows share-menu/copy instructions. No auth is involved.
- Streaming uses HTTP range requests. Unsupported video formats start an HLS
  job; the client polls for readiness and plays the generated playlist. Each
  transcode key has per-user access records under `data/hls/access`; every
  status/segment request re-resolves that user's source path, so revoked shares
  and other accounts cannot read or cancel it.
- Uploads are chunked at 24 MiB (the API caps a chunk at 32 MiB; the body is
  streamed with a cap before buffering). The client uses XHR so progress moves
  inside a chunk, retries transient network errors, and keeps a screen wake lock
  while a transfer runs. Init checks free disk space. The server keeps the
  `.part` file and its offset, so an interrupted upload resumes from the last
  confirmed chunk. Partial uploads older than 24 hours are pruned.
- `can_upload=0` is read-only: the files/upload/trash routes reject mutations and
  the UI hides the controls. Copying out of `shared/*` is rejected.
- ZIP walks cap at 10,000 files and depth 32; requests that exceed it return 413.
  Public folder links reject hidden subpaths even though listings/ZIPs skip them.
- `thumbs.ts` generates 240/480/960 JPEG thumbnails. 480 is the canonical
  cache entry (same key as previous versions); 240 is downscaled and 960 is
  generated from source when possible, falling back to the 480 image for HEIC
  without `libheif`. Upload completion pre-warms the 480 thumbnail in the
  background. The app grid uses `srcset` and auto-loads another 200 items when
  the end of the list is near.
- Cleanup starts with the server via `instrumentation.ts`; it no longer depends
  on an authenticated page load.
- Caddy proxies only loopback, private LAN, Tailscale and the LAN IPv6 prefix.
  Direct public clients get 404. The installed host uses a Cloudflare Tunnel
  that points at `127.0.0.1:3100` and exposes the whole public hostname; it
  bypasses Caddy, so Cloudflare headers are supplied at the edge and Caddy's
  `request_body` limit does not apply to tunnel traffic (the app enforces its
  own upload/login caps).
- SQLite migrations are additive `ensureColumn` calls in `lib/db.ts`; keep the
  schema backward compatible.

## Data model

`data/app.db` contains users, sessions, favorites, watch progress, share grants,
temporary links, public-file owners, profile fields, audit log and login
throttle. `data/` also holds in-progress uploads, thumbnails, previews, avatars,
HLS cache and trash. The filesystem is the source of truth for file listings.

`media_meta` caches `taken_at`, camera, and dimensions per virtual path. Images
are read with `exifr` (buffer input, supports HEIC when EXIF is present); videos
use ffprobe `creation_time`. Timeline requests use a 9-second extraction budget
and return `indexing: true` until all files are cached; uploads populate the row
eagerly.

`file_hashes` stores the SHA-256, size and mtime per virtual path. Uploads and
copies hash in the background; renames/moves follow the path and deletes remove
the row. The Admin duplicate report scans uncached files in 8-second batches.

`albums` and `album_items` store virtual photo/video collections; items point at
the same files and are never copied. `album_items.owner_id` records who added an
item so members can add from their own spaces; the primary key is
`(album_id, owner_id, path)` so two members can add the same-named file.
`album_shares` grants read-only or upload access per user. Album media uses
`album/<albumId>/<rowid>` paths; `resolveMediaPath()` checks album membership in
stream/thumb/preview/media/HLS and resolves the item creator's original path.
Items under `shared/` are resolved against the viewer's own grant instead, so an
album cannot re-share a read-only folder. The PWA manifest lives at
`app/manifest.ts`, the network-only service worker at `public/sw.js`, and
`app/share/route.ts` receives Android share-target uploads into `Private/Shared`.

`media_edits` stores non-destructive adjustment recipes (rotate, straighten,
brightness, crop preset) keyed by storage-relative path; only the file owner
(Private), Public owner or an admin may save one. `/api/edit` renders the result
through a small render limiter, and the original file is never modified. The
thumbnail route applies the same recipe and caches it under the recipe version,
so grids and the timeline show the edited framing. Live Photo playback looks for
a sibling MOV with the same basename; the paired MOV is hidden from listings,
search, home and timeline.

`recovery_codes` stores SHA-256 hashes of one-time codes; enabling 2FA creates a
new set and disabling it clears them. Login accepts a TOTP code (single-use per
time step) or an unused recovery code.

`users.quota_bytes` overrides `DEFAULT_USER_QUOTA_GB`; quota checks walk the
user's Private space on upload start, share-target save and Private copy.

Search metadata is cached per user for 60 seconds (`searchIndex.ts`); mutations
clear it. `/api/files` accepts `limit`/`offset`; the UI still filters locally.

Temporary links store the owner and virtual path plus an expiry; the token itself
is never stored. Expired rows are removed by the cleanup job.

Public file ownership is stored in `public_owners` (`path`, `owner_id`). Uploads,
new folders and copies record the creator; renames/moves follow the path; deletes
forget it; restore re-records it. Ownership is inherited from the nearest
ancestor, so a copied folder covers its contents. Private files do not need a
record because Private paths are owner-scoped. Legacy Public files have no record
and are therefore admin-deletable only.

Share grants are read-only and point at a folder relative to the owner's Private
root. The `shared/<owner>/<folder>` namespace is resolved through the same
canonical-path and symlink guards as Private files.

The app assumes a single instance and a local disk. Do not point multiple app
processes at the same SQLite file without adding a locking/coordination layer.

## Security rules for changes

- Validate at trust boundaries: paths, uploads, ZIP output, media filenames,
  usernames and passwords.
- Keep private paths scoped to the caller's username; never accept a private
  path from another user.
- Serve active content (SVG/HTML/XML/JS/CSS) as downloads, not inline.
- Check `canDeletePath()` before moving a Public item to trash; private paths are
  owner-scoped, and `Empty trash` is admin-only.
- Do not add a general shell/root helper. The hotspot helper is deliberately
  narrow.
- Keep secrets out of the repo; `.env.local`, `data/` and the CA are ignored.
- New mutations need auth, space checks and CSRF/origin checks.
- Do not add a dependency for a few lines; use the standard library or an
  existing package.

## Verification

CI runs typecheck, unit tests and a production build on every push/PR
(`.github/workflows/ci.yml`). Locally:

```bash
npm run typecheck
npm test
npm run build
npm audit
```

There is still no automated browser/E2E suite; check the affected flows against
the live TLS service:

- sign in and session persistence;
- Public and Private browsing;
- upload, pause/resume, move, rename, delete and restore;
- Public ownership: creator can delete, another non-admin cannot, admin can;
- empty trash as a non-admin is rejected;
- share link create/revoke, QR, folder subpath traversal and expiry;
- profile display name/bio/avatar upload and avatar removal;
- ZIP download;
- Photo swipe between photos/videos, video autoplay and Continue watching
  Edit/Clear all;
- direct video and HLS playback with seek;
- sidecar `.srt`/`.vtt` tracks on private and public video pages;
- photo, PDF, audio and text previews;
- admin user create/reset/disable and audit entries;
- HTTP → HTTPS redirect;
- mobile widths for the new Links/Profile pages and the in-app browser gate;
- certificate validation for the current LAN and Tailscale names.

After rebuilding, use `./scripts/deploy.sh`; Next needs a restart to pick up a new
build. Certificate changes use `./deploy/issue-cert.sh`.
