import fs from "node:fs";
import { Readable } from "node:stream";
import { type NextRequest } from "next/server";
import { extension, isInlineSafe, mimeOf } from "./kinds";
import { resolveLink } from "./links";

function contentDisposition(name: string, download: boolean) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${download ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function notFound() {
  return new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}

/** Serve one file from a temporary link, with optional inline viewing. */
export async function serveLinkFile(
  req: NextRequest,
  token: string,
  sub: string | null,
  options: { inline: boolean; head: boolean },
) {
  let target: ReturnType<typeof resolveLink>;
  try {
    target = resolveLink(token, sub);
  } catch {
    return notFound();
  }
  if (target.isDir) return notFound();

  const stat = await fs.promises.stat(target.abs).catch(() => null);
  if (!stat?.isFile()) return notFound();

  const inline =
    options.inline &&
    (isInlineSafe(target.name) || extension(target.name) === "mov");
  const size = stat.size;
  const headers = new Headers({
    "Content-Type": inline ? mimeOf(target.name) : "application/octet-stream",
    "Content-Disposition": contentDisposition(target.name, !inline),
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "Last-Modified": stat.mtime.toUTCString(),
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
    "Referrer-Policy": "no-referrer",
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
  if (options.head || size === 0) return new Response(null, { status, headers });

  const stream = fs.createReadStream(target.abs, {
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
