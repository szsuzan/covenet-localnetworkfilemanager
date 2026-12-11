import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail } from "@/lib/api";
import { kindOf } from "@/lib/kinds";
import { relPath, resolveUserPath, THUMB_ROOT } from "@/lib/paths";
import { trashThumbSource } from "@/lib/trash";
import { createThumb, findCover } from "@/lib/thumbs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const inflight = new Map<string, Promise<void>>();

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);

  const params = new URL(req.url).searchParams;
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
      abs = resolveUserPath(user, rel).abs;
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

  const key = crypto
    .createHash("sha1")
    .update(
      `${relPath(abs)}|${stat.size}|${stat.mtimeMs}|${relPath(targetAbs)}|${targetStat.size}|${targetStat.mtimeMs}|v4`,
    )
    .digest("hex");
  const cached = path.join(THUMB_ROOT, `${key}.jpg`);

  if (!fs.existsSync(cached)) {
    let job = inflight.get(key);
    if (!job) {
      job = (async () => {
        const temp = `${cached}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp.jpg`;
        try {
          await createThumb(targetKind, targetAbs, temp);
          fs.renameSync(temp, cached);
        } catch (error) {
          fs.rmSync(temp, { force: true });
          fs.rmSync(`${temp}.2`, { force: true });
          throw error;
        }
      })();
      inflight.set(key, job);
      void job.finally(() => inflight.delete(key)).catch(() => {});
    }
    try {
      await job;
    } catch {
      return fail("Could not generate thumbnail", 404);
    }
  }

  if (!fs.existsSync(cached)) return fail("Could not generate thumbnail", 404);

  const buffer = await fs.promises.readFile(cached);
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(buffer.length),
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
