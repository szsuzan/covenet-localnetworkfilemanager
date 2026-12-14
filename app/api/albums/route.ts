import fs from "node:fs";
import { type NextRequest } from "next/server";
import { apiUser, fail, jsonNoStore, originOk, safeError } from "@/lib/api";
import { albumAccess, resolveAlbumMedia } from "@/lib/albums";
import { db } from "@/lib/db";
import { kindOf } from "@/lib/kinds";
import { resolveUserPath } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type AlbumRow = {
  id: number;
  name: string;
  createdAt: number;
  owner: string;
  owned: number;
  canUpload: number;
};

function listAlbums(userId: number) {
  const albums = db()
    .prepare(
      `SELECT a.id, a.name, a.created_at AS createdAt, u.username AS owner,
              CASE WHEN a.owner_id = ? THEN 1 ELSE 0 END AS owned,
              CASE WHEN a.owner_id = ? THEN 1 ELSE COALESCE(s.can_upload, 0) END AS canUpload
       FROM albums a
       JOIN users u ON u.id = a.owner_id
       LEFT JOIN album_shares s ON s.album_id = a.id AND s.user_id = ?
       WHERE a.owner_id = ? OR s.user_id = ?
       ORDER BY a.created_at DESC`,
    )
    .all(userId, userId, userId, userId, userId) as AlbumRow[];
  const count = db().prepare("SELECT COUNT(*) AS c FROM album_items WHERE album_id = ?");
  const covers = db().prepare(
    "SELECT rowid AS id FROM album_items WHERE album_id = ? ORDER BY added_at DESC LIMIT 4",
  );
  return albums.map((album) => ({
    ...album,
    owned: Boolean(album.owned),
    canUpload: Boolean(album.canUpload),
    count: (count.get(album.id) as { c: number }).c,
    covers: (covers.all(album.id) as Array<{ id: number }>).map(
      (row) => `album/${album.id}/${row.id}`,
    ),
  }));
}

function albumItems(
  user: { id: number; username: string },
  albumId: number,
) {
  const rows = db()
    .prepare("SELECT rowid AS id FROM album_items WHERE album_id = ? ORDER BY added_at DESC")
    .all(albumId) as Array<{ id: number }>;
  const items = [];
  for (const row of rows) {
    try {
      const media = resolveAlbumMedia(user, `album/${albumId}/${row.id}`);
      const kind = kindOf(media.name);
      if (kind !== "image" && kind !== "video") continue;
      items.push({
        name: media.name,
        path: media.virtual,
        isDir: false,
        size: media.stat.size,
        mtime: Math.floor(media.stat.mtimeMs),
        kind,
      });
    } catch {
      /* file removed or owner disabled */
    }
  }
  return items;
}

function shareState(userId: number, albumId: number) {
  const users = db()
    .prepare(
      "SELECT id, username FROM users WHERE disabled = 0 AND id <> ? ORDER BY username",
    )
    .all(userId) as Array<{ id: number; username: string }>;
  const shares = db()
    .prepare("SELECT user_id AS userId, can_upload AS canUpload FROM album_shares WHERE album_id = ?")
    .all(albumId) as Array<{ userId: number; canUpload: number }>;
  return {
    users,
    shares: shares.map((share) => ({ ...share, canUpload: Boolean(share.canUpload) })),
  };
}

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  const params = new URL(req.url).searchParams;
  const id = Number(params.get("id"));
  const share = Number(params.get("share"));

  if (Number.isInteger(share) && share > 0) {
    const access = albumAccess(user, share);
    if (!access || access.album.owner_id !== user.id) return fail("Album not found", 404);
    return jsonNoStore({ ...shareState(user.id, share), albums: listAlbums(user.id) });
  }

  if (Number.isInteger(id) && id > 0) {
    if (!albumAccess(user, id)) return fail("Album not found", 404);
    return jsonNoStore({ albums: listAlbums(user.id), items: albumItems(user, id) });
  }

  return jsonNoStore({ albums: listAlbums(user.id) });
}

export async function POST(req: NextRequest) {
  if (!originOk(req)) return fail("Bad origin", 403);
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);

  const body = (await req.json().catch(() => null)) as
    | {
        action?: string;
        id?: number;
        name?: string;
        path?: string;
        paths?: string[];
        userIds?: number[];
        members?: Array<{ userId: number; canUpload?: boolean }>;
        canUpload?: boolean;
      }
    | null;
  if (!body?.action) return fail("Missing action");

  try {
    if (body.action === "create") {
      const name = (body.name || "").trim().slice(0, 80);
      if (!name) return fail("Album name required");
      const info = db()
        .prepare("INSERT INTO albums (owner_id, name, created_at) VALUES (?, ?, ?)")
        .run(user.id, name, Date.now());
      return jsonNoStore({ albums: listAlbums(user.id), id: Number(info.lastInsertRowid) });
    }

    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) return fail("Album not found", 404);
    const access = albumAccess(user, id);
    if (!access) return fail("Album not found", 404);

    if (body.action === "delete") {
      if (access.album.owner_id !== user.id) return fail("Album not found", 404);
      db().prepare("DELETE FROM albums WHERE id = ?").run(id);
      return jsonNoStore({ albums: listAlbums(user.id) });
    }

    if (body.action === "add") {
      if (!access.canUpload) return fail("Album is read-only", 403);
      const paths = (body.paths || []).slice(0, 100);
      const insert = db().prepare(
        "INSERT OR IGNORE INTO album_items (album_id, path, added_at, owner_id) VALUES (?, ?, ?, ?)",
      );
      let added = 0;
      for (const rel of paths) {
        try {
          const { abs } = resolveUserPath(user, rel);
          const stat = fs.statSync(abs);
          const kind = kindOf(abs);
          if (!stat.isFile() || (kind !== "image" && kind !== "video")) continue;
          const info = insert.run(id, rel, Date.now(), user.id);
          added += Number(info.changes) || 0;
        } catch {
          /* skip inaccessible items */
        }
      }
      return jsonNoStore({ albums: listAlbums(user.id), added });
    }

    if (body.action === "remove") {
      if (!body.path) return fail("Missing path");
      const match = /^album\/(\d+)\/(\d+)$/.exec(body.path);
      const rowId = match ? Number(match[2]) : 0;
      if (rowId) {
        const item = db()
          .prepare("SELECT owner_id FROM album_items WHERE rowid = ? AND album_id = ?")
          .get(rowId, id) as { owner_id: number | null } | undefined;
        if (!item) return fail("Item not found", 404);
        if (access.album.owner_id !== user.id && item.owner_id !== user.id) {
          return fail("Not allowed", 403);
        }
        db().prepare("DELETE FROM album_items WHERE rowid = ? AND album_id = ?").run(rowId, id);
      } else {
        const rows = db()
          .prepare("SELECT rowid AS rowid, owner_id FROM album_items WHERE album_id = ? AND path = ?")
          .all(id, body.path) as Array<{ rowid: number; owner_id: number }>;
        let removed = 0;
        for (const row of rows) {
          if (access.album.owner_id === user.id || row.owner_id === user.id) {
            db().prepare("DELETE FROM album_items WHERE rowid = ? AND album_id = ?").run(row.rowid, id);
            removed += 1;
          }
        }
        if (removed === 0 && rows.length > 0) return fail("Not allowed", 403);
      }
      return jsonNoStore({ albums: listAlbums(user.id) });
    }

    if (body.action === "share") {
      if (access.album.owner_id !== user.id) return fail("Album not found", 404);
      const members = Array.isArray(body.members)
        ? body.members
        : (Array.isArray(body.userIds) ? body.userIds : []).map((userId) => ({
            userId,
            canUpload: Boolean(body.canUpload),
          }));
      const valid = db()
        .prepare("SELECT id FROM users WHERE disabled = 0 AND id <> ?")
        .all(user.id) as Array<{ id: number }>;
      const allowed = new Set(valid.map((row) => row.id));
      const target = members.filter(
        (member) => Number.isInteger(member.userId) && allowed.has(member.userId),
      );
      const database = db();
      database.prepare("DELETE FROM album_shares WHERE album_id = ?").run(id);
      const insert = database.prepare(
        "INSERT INTO album_shares (album_id, user_id, can_upload) VALUES (?, ?, ?)",
      );
      for (const member of target) insert.run(id, member.userId, member.canUpload ? 1 : 0);
      return jsonNoStore({ ...shareState(user.id, id), albums: listAlbums(user.id) });
    }

    return fail("Unknown action");
  } catch (error) {
    return fail(safeError(error, "Album operation failed"));
  }
}
