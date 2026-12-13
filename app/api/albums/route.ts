import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail, originOk, safeError } from "@/lib/api";
import { db } from "@/lib/db";
import { kindOf } from "@/lib/kinds";
import { resolveUserPath } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type AlbumRow = { id: number; owner_id: number; name: string; created_at: number };
type AlbumItem = { path: string; added_at: number };

function owned(userId: number, id: number) {
  return db()
    .prepare("SELECT * FROM albums WHERE id = ? AND owner_id = ?")
    .get(id, userId) as AlbumRow | undefined;
}

function listAlbums(userId: number) {
  const albums = db()
    .prepare("SELECT id, name, created_at AS createdAt FROM albums WHERE owner_id = ? ORDER BY created_at DESC")
    .all(userId) as Array<{ id: number; name: string; createdAt: number }>;
  const count = db().prepare("SELECT COUNT(*) AS c FROM album_items WHERE album_id = ?");
  const covers = db()
    .prepare("SELECT path FROM album_items WHERE album_id = ? ORDER BY added_at DESC LIMIT 4");
  return albums.map((album) => ({
    ...album,
    count: (count.get(album.id) as { c: number }).c,
    covers: (covers.all(album.id) as Array<{ path: string }>).map((row) => row.path),
  }));
}

function albumItems(user: { id: number; username: string }, id: number) {
  const rows = db()
    .prepare("SELECT path, added_at FROM album_items WHERE album_id = ? ORDER BY added_at DESC")
    .all(id) as AlbumItem[];
  const items = [];
  for (const row of rows) {
    try {
      const { abs } = resolveUserPath(user, row.path);
      const stat = fs.statSync(abs);
      if (!stat.isFile()) continue;
      const kind = kindOf(abs);
      if (kind !== "image" && kind !== "video") continue;
      items.push({
        name: path.basename(abs),
        path: row.path,
        isDir: false,
        size: stat.size,
        mtime: Math.floor(stat.mtimeMs),
        kind,
      });
    } catch {
      /* access lost or file removed */
    }
  }
  return items;
}

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (Number.isInteger(id) && id > 0) {
    if (!owned(user.id, id)) return fail("Album not found", 404);
    return NextResponse.json({ albums: listAlbums(user.id), items: albumItems(user, id) });
  }
  return NextResponse.json({ albums: listAlbums(user.id) });
}

export async function POST(req: NextRequest) {
  if (!originOk(req)) return fail("Bad origin", 403);
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);

  const body = (await req.json().catch(() => null)) as
    | { action?: string; id?: number; name?: string; path?: string; paths?: string[] }
    | null;
  if (!body?.action) return fail("Missing action");

  try {
    if (body.action === "create") {
      const name = (body.name || "").trim().slice(0, 80);
      if (!name) return fail("Album name required");
      const info = db()
        .prepare("INSERT INTO albums (owner_id, name, created_at) VALUES (?, ?, ?)")
        .run(user.id, name, Date.now());
      return NextResponse.json({ albums: listAlbums(user.id), id: Number(info.lastInsertRowid) });
    }

    if (body.action === "delete") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || !owned(user.id, id)) {
        return fail("Album not found", 404);
      }
      db().prepare("DELETE FROM albums WHERE id = ?").run(id);
      return NextResponse.json({ albums: listAlbums(user.id) });
    }

    if (body.action === "add") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || !owned(user.id, id)) {
        return fail("Album not found", 404);
      }
      const paths = (body.paths || []).slice(0, 100);
      const insert = db().prepare(
        "INSERT OR IGNORE INTO album_items (album_id, path, added_at) VALUES (?, ?, ?)",
      );
      let added = 0;
      for (const rel of paths) {
        try {
          const { abs } = resolveUserPath(user, rel);
          const stat = fs.statSync(abs);
          const kind = kindOf(abs);
          if (!stat.isFile() || (kind !== "image" && kind !== "video")) continue;
          insert.run(id, rel, Date.now());
          added += 1;
        } catch {
          /* skip inaccessible items */
        }
      }
      return NextResponse.json({ albums: listAlbums(user.id), added });
    }

    if (body.action === "remove") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || !owned(user.id, id) || !body.path) {
        return fail("Album not found", 404);
      }
      db()
        .prepare("DELETE FROM album_items WHERE album_id = ? AND path = ?")
        .run(id, body.path);
      return NextResponse.json({ albums: listAlbums(user.id) });
    }

    return fail("Unknown action");
  } catch (error) {
    return fail(safeError(error, "Album operation failed"));
  }
}
