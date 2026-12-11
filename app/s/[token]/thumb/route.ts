import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { kindOf } from "@/lib/kinds";
import { resolveLink } from "@/lib/links";
import { relPath, THUMB_ROOT } from "@/lib/paths";
import { createThumb, findCover } from "@/lib/thumbs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const inflight = new Map<string, Promise<void>>();

function notFound() {
  return new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const sub = new URL(req.url).searchParams.get("p");

  let target: ReturnType<typeof resolveLink>;
  try {
    target = resolveLink(token, sub);
  } catch {
    return notFound();
  }

  const targetStat = await fs.promises.stat(target.abs).catch(() => null);
  if (!targetStat) return notFound();

  let sourceAbs: string;
  let thumbKind: "image" | "video" | "pdf";
  let keyInput: string;

  if (target.isDir) {
    const cover = await findCover(target.abs);
    if (!cover) return notFound();
    const coverStat = await fs.promises.stat(cover.abs).catch(() => null);
    if (!coverStat?.isFile()) return notFound();
    sourceAbs = cover.abs;
    thumbKind = cover.kind as "image" | "video" | "pdf";
    // Same key as /api/thumb for a folder cover.
    keyInput = `${relPath(target.abs)}|${targetStat.size}|${targetStat.mtimeMs}|${relPath(cover.abs)}|${coverStat.size}|${coverStat.mtimeMs}|v4`;
  } else {
    const kind = kindOf(target.name);
    if (!["image", "video", "pdf"].includes(kind) || !targetStat.isFile()) {
      return notFound();
    }
    sourceAbs = target.abs;
    thumbKind = kind as "image" | "video" | "pdf";
    keyInput = `${relPath(target.abs)}|${targetStat.size}|${targetStat.mtimeMs}|${relPath(target.abs)}|${targetStat.size}|${targetStat.mtimeMs}|v4`;
  }

  const key = crypto.createHash("sha1").update(keyInput).digest("hex");
  const cached = path.join(THUMB_ROOT, `${key}.jpg`);

  if (!fs.existsSync(cached)) {
    let job = inflight.get(key);
    if (!job) {
      job = (async () => {
        const temp = `${cached}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp.jpg`;
        try {
          await createThumb(thumbKind, sourceAbs, temp);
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
      return notFound();
    }
  }

  const buffer = await fs.promises.readFile(cached).catch(() => null);
  if (!buffer) return notFound();
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Length": String(buffer.length),
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
    },
  });
}
