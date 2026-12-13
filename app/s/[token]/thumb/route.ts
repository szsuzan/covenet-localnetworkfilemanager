import fs from "node:fs";
import { NextResponse, type NextRequest } from "next/server";
import { kindOf } from "@/lib/kinds";
import { resolveLink } from "@/lib/links";
import { ensureThumb, findCover, thumbWidth } from "@/lib/thumbs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
  const url = new URL(req.url);
  const sub = url.searchParams.get("p");
  const width = thumbWidth(url.searchParams.get("w"));

  let target: ReturnType<typeof resolveLink>;
  try {
    target = resolveLink(token, sub);
  } catch {
    return notFound();
  }

  const targetStat = await fs.promises.stat(target.abs).catch(() => null);
  if (!targetStat) return notFound();

  let sourceAbs: string;
  let sourceStat: fs.Stats;
  let thumbKind: "image" | "video" | "pdf";

  if (target.isDir) {
    const cover = await findCover(target.abs);
    if (!cover) return notFound();
    const coverStat = await fs.promises.stat(cover.abs).catch(() => null);
    if (!coverStat?.isFile()) return notFound();
    sourceAbs = cover.abs;
    sourceStat = coverStat;
    thumbKind = cover.kind as "image" | "video" | "pdf";
  } else {
    const kind = kindOf(target.name);
    if (!["image", "video", "pdf"].includes(kind) || !targetStat.isFile()) {
      return notFound();
    }
    sourceAbs = target.abs;
    sourceStat = targetStat;
    thumbKind = kind as "image" | "video" | "pdf";
  }

  const cached = await ensureThumb(
    target.abs,
    targetStat,
    sourceAbs,
    sourceStat,
    thumbKind,
    width,
  ).catch(() => null);
  if (!cached) return notFound();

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
