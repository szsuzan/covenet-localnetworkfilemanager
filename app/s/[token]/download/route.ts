import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { type NextRequest } from "next/server";
import { resolveLink } from "@/lib/links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function contentDisposition(name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function notFound() {
  return new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}

async function handler(req: NextRequest, head: boolean, token: string) {
  let link: ReturnType<typeof resolveLink>;
  try {
    link = resolveLink(token);
  } catch {
    return notFound();
  }

  const stat = await fs.promises.stat(link.abs).catch(() => null);
  if (!stat) return notFound();

  const size = stat.size;
  const headers = new Headers({
    "Content-Type": "application/octet-stream",
    "Content-Disposition": contentDisposition(link.name),
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "Last-Modified": stat.mtime.toUTCString(),
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'",
  });

  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = req.headers.get("range");
  if (range && size > 0) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      headers.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    const [, rawStart, rawEnd] = match;
    if (rawStart === "" && rawEnd !== "") {
      start = Math.max(0, size - Number(rawEnd));
    } else {
      start = rawStart === "" ? 0 : Number(rawStart);
      end = rawEnd === "" ? size - 1 : Math.min(Number(rawEnd), size - 1);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      headers.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    status = 206;
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  }

  headers.set("Content-Length", String(size === 0 ? 0 : end - start + 1));

  if (head || size === 0) return new Response(null, { status, headers });

  const stream = fs.createReadStream(link.abs, {
    start,
    end,
    highWaterMark: 512 * 1024,
  });
  stream.on("error", () => stream.destroy());
  return new Response(Readable.toWeb(stream) as unknown as BodyInit, {
    status,
    headers,
  });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  return handler(req, false, token);
}

export async function HEAD(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  return handler(req, true, token);
}
