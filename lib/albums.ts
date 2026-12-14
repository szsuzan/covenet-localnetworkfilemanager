import fs from "node:fs";
import path from "node:path";
import { db } from "./db";
import { resolveUserPath } from "./paths";

type Album = { id: number; owner_id: number; name: string };

export type AlbumAccess = {
  album: Album;
  canUpload: boolean;
};

export function albumAccess(
  user: { id: number },
  albumId: number,
): AlbumAccess | null {
  const album = db()
    .prepare("SELECT id, owner_id, name FROM albums WHERE id = ?")
    .get(albumId) as Album | undefined;
  if (!album) return null;
  if (album.owner_id === user.id) return { album, canUpload: true };
  const share = db()
    .prepare("SELECT can_upload FROM album_shares WHERE album_id = ? AND user_id = ?")
    .get(albumId, user.id) as { can_upload: number } | undefined;
  if (!share) return null;
  return { album, canUpload: Boolean(share.can_upload) };
}

/** Resolve an `album/<id>/<rowid>` media path for a viewer. */
export function resolveAlbumMedia(
  user: { id: number; username: string },
  rel: string,
) {
  const match = /^album\/(\d+)\/(\d+)$/.exec(rel);
  if (!match) throw new Error("Not found");
  const albumId = Number(match[1]);
  const rowId = Number(match[2]);
  if (!albumAccess(user, albumId)) throw new Error("Not found");

  const item = db()
    .prepare(
      "SELECT path, owner_id FROM album_items WHERE rowid = ? AND album_id = ?",
    )
    .get(rowId, albumId) as { path: string; owner_id: number | null } | undefined;
  if (!item) throw new Error("Not found");

  const album = db()
    .prepare("SELECT owner_id FROM albums WHERE id = ?")
    .get(albumId) as { owner_id: number };
  const ownerId = item.owner_id ?? album.owner_id;
  const owner = db()
    .prepare("SELECT username FROM users WHERE id = ? AND disabled = 0")
    .get(ownerId) as { username: string } | undefined;
  if (!owner) throw new Error("Not found");

  // A shared/ path must be re-checked against the viewer's own grant, not the
  // grant of whoever added it, so an album cannot re-share a read-only folder.
  const resolveAs = item.path.startsWith("shared/") ? user : { username: owner.username };
  const { abs } = resolveUserPath(resolveAs, item.path);
  const stat = fs.statSync(abs);
  if (!stat.isFile()) throw new Error("Not found");
  return { abs, stat, ownerId, virtual: rel, name: path.basename(abs) };
}

/** Resolve a normal virtual path or an album media path. */
export function resolveMediaPath(
  user: { id: number; username: string },
  rel: string,
) {
  if (rel.startsWith("album/")) return resolveAlbumMedia(user, rel);
  const { abs } = resolveUserPath(user, rel);
  return {
    abs,
    stat: fs.statSync(abs),
    ownerId: user.id,
    virtual: rel,
    name: path.basename(abs),
  };
}
