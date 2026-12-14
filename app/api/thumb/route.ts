import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { kindOf } from "@/lib/kinds";
import { resolveMediaPath } from "@/lib/albums";
import { relPath } from "@/lib/paths";
import { trashThumbSource } from "@/lib/trash";
import { ensureThumb, findCover, thumbWidth, type ThumbEdit } from "@/lib/thumbs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);

  const params = new URL(req.url).searchParams;
  const width = thumbWidth(params.get("w"));
  const version = params.get("v");
  // Versioned URLs are immutable; album/home covers pass 0 and stay fresh for 1h.
  const cacheControl =
    version && version !== "0"
      ? "private, max-age=31536000, immutable"
      : "private, max-age=3600";
  let responseCache = cacheControl;
  const trashId = params.get("trash");
  let abs: string;
  let displayName: string;
  if (trashId) {
    try {
      const source = await trashThumbSource(user, trashId);
      abs = source.abs;
      displayName = source.name;
    } catch {
      return fail("Not found", 404);
    }
  } else {
    const rel = params.get("path") || "";
    try {
      abs = resolveMediaPath(user, rel).abs;
    } catch {
      return fail("Invalid path", 400);
    }
    displayName = path.basename(abs);
  }

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(abs);
  } catch {
    return fail("Not found", 404);
  }
  if (!stat.isFile() && !stat.isDirectory()) return fail("Not a file", 400);

  const kind = kindOf(displayName, stat.isDirectory());
  if (!["image", "video", "pdf", "folder"].includes(kind)) {
    return fail("No thumbnail", 404);
  }

  let targetAbs = abs;
  let targetKind = kind;
  let targetStat = stat;
  if (kind === "folder") {
    const cover = await findCover(abs);
    if (!cover) return fail("No thumbnail", 404);
    targetAbs = cover.abs;
    targetKind = cover.kind;
    targetStat = await fs.promises.stat(targetAbs);
  }

  let cached: string;
  try {
    let edit: ThumbEdit | undefined;
    if (targetKind === "image") {
      const row = db()
        .prepare(
          "SELECT rotate, straighten, brightness, crop, updated_at FROM media_edits WHERE path = ?",
        )
        .get(relPath(targetAbs)) as
        | { rotate: number; straighten: number; brightness: number; crop: string; updated_at: number }
        | undefined;
      if (row) edit = { ...row, updatedAt: row.updated_at };
    }
    if (edit) responseCache = "private, max-age=60";
    cached = await ensureThumb(abs, stat, targetAbs, targetStat, targetKind, width, edit);
  } catch {
    return fail("Could not generate thumbnail", 404);
  }

  const buffer = await fs.promises.readFile(cached);
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(buffer.length),
      "Cache-Control": responseCache,
    },
  });
}
