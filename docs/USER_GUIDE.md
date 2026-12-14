# CoveNet user guide

CoveNet is the private file and media server on this network. This guide is for
people who have an account. For server setup, see
[Operations](OPERATIONS.md); for admin tasks, see [Admin guide](ADMIN_GUIDE.md).

## Open CoveNet

Use the stable address:

```
https://HOST.local:3000
```

The IP address also works, for example `https://LAN-IP:3000`. Plain
`http://` links redirect to HTTPS automatically, so an old bookmark still works.

### First visit: trust the certificate

CoveNet uses a local certificate authority. The first visit shows a browser
warning. That is expected until the CoveNet CA is installed.

1. Continue to the login page.
2. Click **Install the CoveNet certificate**.
3. Install the downloaded `cove-ca.crt` as a trusted root/CA.
4. Reload the page; the warning should be gone.

See [Trust the CA](OPERATIONS.md#trust-the-ca-on-a-client) for platform-specific
steps. On a phone, this is a one-time setup per device.

## Sign in

1. Enter your username and password.
2. If 2FA is enabled, enter the six-digit authenticator code.
3. If the admin gave you a temporary password, CoveNet asks you to change it before
   you can open files.

New passwords must be at least 8 characters and use at least three of:
lowercase, uppercase, numbers, symbols.

## The interface

The left sidebar (or bottom navigation on a phone) has:

On narrow screens, tap the menu button in the top bar to open the full sidebar
drawer; the bottom bar keeps the five most-used sections.

| Section | What it shows |
|---|---|
| **Home** | A public overview with continue watching, recent videos, albums and folders |
| **Timeline** | Photos and videos grouped by capture date, with “On this day” |
| **Recent** | Files uploaded recently |
| **Favorites** | Files and folders you have starred |
| **Public** | Files every signed-in user can see |
| **Private** | Your own folder; other users cannot see it |
| **Shared with me** | Read-only folders other users have shared with you |
| **Trash** | Deleted items waiting to be restored or purged |
| **Links** | Every active temporary link you created |
| **Profile** | Your display name, bio and avatar |

The top bar has search, the grid/list switch, sort order, upload controls and
your account menu. Search matches file and folder names inside Public, your own
Private space and folders shared with you; results can be filtered by type and
date.

### Views and sorting

- Use the grid/list buttons to change the layout.
- Use the sort menu to sort by name, date or size, and the arrow button to reverse
  the order.
- Breadcrumbs at the top show where you are; click a crumb to go back.
- Browser back/forward moves through folders, closes an open viewer, and restores
  or clears the current search.

### Timeline

Open **Timeline** in the sidebar or the account menu to see photos and videos
from Public, your Private space and folders shared with you, grouped by the date
the camera recorded. Use the month chips to jump, scroll through the days, and
look for **On this day** at the top. Files without a capture date fall back to
their modified date; the first load may say it is still reading older photos.

### Albums

**Albums** are collections that do not copy files. Create one on the Albums page,
then select photos/videos in Files and choose **Add to album**. Removing an item
from an album leaves the original file untouched; deleting an album never deletes
files.

Album owners can press **Share album**, choose users and optionally allow each
selected member to add their own photos/videos. Shared albums appear with the
owner’s name; a read-only shared album cannot be added to.

### Install and share from a phone

CoveNet is installable as a PWA from a supported browser. On Android, the
installed app can receive shared photos/videos; they are saved under
`Private/Shared`. iOS does not support web share targets.

## Public and Private spaces

- **Public** is shared with every signed-in account. Anyone who can upload can
  add files or folders there.
- **Private** belongs to you. Other users cannot browse it, and the admin UI does
  not provide a file browser for it.
- The admin can still reset passwords, so privacy is enforced by the application,
  not by the operating system. See [Security](../SECURITY.md).

### Sharing a Private folder

1. Open **Private** and find the folder.
2. Use the **Share** action on the folder.
3. Select one or more existing users and save.

Recipients see the folder under **Shared with me**. They get **read-only**
access: browse, stream, preview and download, but no upload, rename, move, copy
into their own space, delete or re-share. Uncheck users in the same Share dialog
to revoke access.

Renaming, moving or deleting the folder revokes its shares. Folder shares are
between named accounts only.

### Temporary download links

A file or folder can be shared with a link instead of an account:

1. Open the item in **Public** or your **Private** space.
2. Use the **Temporary link** action.
3. Choose **1 hour**, **24 hours** or **7 days**, then **Create link**.
4. Copy the link or show the QR code, and send it. Anyone who can reach CoveNet
   can use it until it expires, without signing in.

File links open a page where images, video, audio, PDFs and text files can be
viewed or streamed directly, with a download button. Folder links open a
read-only thumbnail grid like a photo album; recipients can open files, browse
subfolders and download the whole folder as a ZIP. Hidden files and symlinks are
not listed or included.

`.mov` videos play where the browser supports them (Safari and most Chromium
builds); otherwise the page shows a generated thumbnail and the download button.
Formats such as MKV and AVI are shown as a thumbnail only.

Links are read-only. You can revoke one at any time in the same dialog, or from
the **Links** page, which lists all your active links and their expiry. The full
URL is shown only when you create it, so copy it then; if you lose it, revoke it
and create a new one. Expired links stop working, and renaming, moving or
deleting the item invalidates its links. Shared folders cannot be published this
way.

“Public” here means anyone who can reach the link page. The app and login are
normally reachable at the LAN/Tailscale address; a host may also expose the whole
site, including login and `/s/*` links, on a public hostname through a Cloudflare
tunnel. Links use the stable host configured in `PUBLIC_LINK_ORIGIN` (usually the
tunnel hostname), so they keep working when the laptop changes networks. If the
dialog warns that the link uses a raw IP, ask the admin to set
`PUBLIC_LINK_ORIGIN` or open CoveNet through a stable hostname.

In-app browsers — Messenger, Instagram, WhatsApp and similar — usually block
file downloads and ignore download headers. If someone opens a link there,
CoveNet shows a full-screen **Open this link in your browser** gate before the
content:

- **Open in default browser** uses an Android intent or a new-window link on iOS.
- **Copy link** lets the recipient paste it into Safari/Chrome.
- **Continue in this app** dismisses the gate for that tab.

On iOS, no web API can force a switch from an in-app browser to Safari, so the
share/⋯ menu or the copied link is the guaranteed fallback. A website cannot
force those apps to download a file or leave their browser.

## Upload files

Uploads require the **upload** permission on your account. If the Upload button
is missing, ask the admin to enable it. Accounts without upload permission are
read-only: Upload/New folder/Copy/Move/Delete and trash restore/delete are hidden
and rejected by the API.

Ways to upload:

- **Upload** — choose one or more files.
- **Upload folder** — choose a folder; its structure is preserved.
- **Camera** — take a photo or record a video on a phone.
- **Drag and drop** files or folders onto the file list.
- **Drop to Public** — dropping on the Public home screen uploads to the Public
  root.

Large uploads run in chunks. The uploads panel shows progress and lets you pause,
resume or cancel a transfer. You can leave the folder while an upload continues.

Phones pause web apps when the screen locks or the app goes to the background.
CoveNet keeps the screen awake while an upload is active and keeps the confirmed
progress on the server. If the phone pauses or drops the connection, the upload
resumes from the last completed chunk when you return to the app or the network
comes back. On mobile, re-selecting the same file also continues a partial
upload. Partial uploads are kept for 24 hours.

The maximum file size is configured by the admin (`MAX_UPLOAD_GB`). Ask the admin
if a large file is rejected.

## Organize files

- **New folder** creates a folder in the current location.
- **Rename** changes the name of one selected item.
- **Copy** marks items to be copied; open the destination folder and choose
  **Paste** to duplicate them there. The clipboard stays available, so you can
  paste the same items into several folders.
- **Move** (or the scissors icon) marks items; open the destination folder and
  choose **Paste** to move them there. Cut items appear faded until pasted.
- If a name already exists at the destination, a numbered copy is created
  instead of overwriting anything.
- **Delete** moves items to Trash. In Public, you can delete only items you created;
  Private items are yours; legacy Public items without an owner record can be
  deleted only by an admin.
- Only admins can **Empty trash**; anyone can restore or permanently delete their
  own items from it.
- Select multiple items with the checkboxes, then use **Download ZIP**, **Copy**,
  **Move** or **Delete** in the selection bar.
- `Ctrl+C`/`Ctrl+X` mark the selection; `Ctrl+V` pastes into the current folder.
- `Ctrl+A` selects everything on the page; `Esc` clears the selection.

Folder downloads are ZIP streams and are prepared on the fly. Very large folders
take longer to start.

## View and play files

Click a file to open the viewer.

| Type | What you can do |
|---|---|
| Video | Plays automatically (muted first if the browser blocks sound), play/pause, seek, volume, playback speed, picture-in-picture, fullscreen, keyboard controls; resumes where you stopped; sidecar subtitles appear in the player menu when a `.srt`/`.vtt` sits next to the video |
| Photo | Swipe left/right on a phone (or use the arrows) to move through photos **and videos** in the folder; zoom, pan, rotate, slideshow; the **i** button shows capture date, camera, dimensions and size; **Adjust** saves non-destructive rotate/straighten/brightness/crop presets for files you own, and thumbnails/timeline update to match; read-only shared files cannot be adjusted; **Live** plays the paired MOV of a Live Photo, which is no longer listed as a separate video |
| PDF | Page navigation, zoom, fullscreen |
| Audio | Play with standard browser controls |
| Text | Read the file in the browser |

MP4/WebM files play directly. MKV, HEVC, AVI and other formats are transcoded to
HLS on demand; the first play may take a moment while the server prepares
segments. Seeking ahead in a transcoded video waits for the next segment.

Other files download normally.

### Video shortcuts

The player uses the usual video controls. Keyboard shortcuts work while the
player is open; click the video first if the page has focus elsewhere.

## Favorites, recent and progress

- Click the star on a file or folder to add it to **Favorites**.
- **Recent** lists recently uploaded files.
- Video progress is saved per account and offered again on the next play; the
  home page also has a **Continue watching** row. Progress is cleared
  automatically near the end of a video.
- On **Continue watching**, choose **Edit** to remove individual entries or
  **Clear all** to empty the row.

## Trash

Deleting a file moves it to **Trash**; it is not immediately destroyed.

- **Restore** puts the item back.
- **Delete** from Trash removes it permanently; only the creator or an admin can
  do this for a Public item.
- **Empty trash** permanently removes everything currently in Trash and is
  available to admins only.
- Trash is purged automatically after 30 days (configurable by the admin).

Deleting an account archives that user's Private folder in Trash; their Public
files stay in Public.

## Profile and security

Open your account menu → **Profile** to change your display name, short bio and
avatar (PNG/JPEG/WebP up to 4 MB). Your avatar and display name appear in the
sidebar and user menu. The username cannot be changed.

Open **Account security** to:

- change your password;
- enable or disable TOTP two-factor authentication;
- create one-time recovery codes;
- sign out all of your sessions.

Enabling 2FA shows a QR code, a secret and ten recovery codes. Scan the QR code,
enter a six-digit code to finish, and store the recovery codes offline. Each
recovery code works once at sign-in; create a fresh set from the same panel if
you use them up. If both the authenticator and codes are lost, an admin must
reset 2FA for you.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `/` | Focus search |
| `Ctrl+A` | Select all visible items |
| `Ctrl+C` | Copy the selected items |
| `Ctrl+X` | Cut (move) the selected items |
| `Ctrl+V` | Paste into the current folder |
| `Delete` | Move selected items to Trash |
| `Esc` | Close the viewer/dialog or clear selection |

## Phone and tablet

The layout switches to bottom navigation on narrow screens. Uploads from the
camera roll and the camera capture button work over HTTPS once the CoveNet CA is
trusted. The account menu (top-right) opens **Profile**, **Links**, Trash and
**Account security** on phones.

If a phone warns "no internet" while connected to the laptop hotspot, keep the
Wi-Fi connection and choose "stay connected"; CoveNet is local-only.

## Common problems

| Symptom | Fix |
|---|---|
| Certificate warning | Install `cove-ca.crt` as a trusted root/CA, then reload |
| Login does not stick | Make sure the address starts with `https://`; clear old `http://` tabs |
| `502 Bad Gateway` | Server-side issue; ask the admin to check the CoveNet services |
| `HOST.local` does not resolve | Use the current IP, or check that mDNS/multicast is allowed on the Wi-Fi |
| Photos show a placeholder | HEIC/HEIF support may be missing on the server; ask the admin to install `libheif` and restart CoveNet |
| "Too many attempts" | Wait 15 minutes or ask the admin to clear the lockout |
| Upload button missing | Ask the admin to enable upload permission |

More server-side troubleshooting is in [Operations](OPERATIONS.md#troubleshooting).
