import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { ZipFile } from "yazl";
import { type NextRequest } from "next/server";
import { resolveLink } from "@/lib/links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function notFound() {
  return new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  });
}

async function addDirectory(archive: ZipFile, absDir: string, prefix: string) {
  const entries = await fs.promises.readdir(absDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isSymbolicLink()) continue; // never follow links outside the link root
    const full = path.join(absDir, entry.name);
    const name = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      await addDirectory(archive, full, name);
    } else if (entry.isFile()) {
      archive.addFile(full, name);
    }
  }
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
  if (!target.isDir) return notFound();

  const archive = new ZipFile();
  const output = archive.outputStream as unknown as Readable;
  output.on("error", () => output.destroy());
  req.signal.addEventListener("abort", () => output.destroy());

  try {
    await addDirectory(archive, target.abs, target.name);
  } catch {
    output.destroy();
    return notFound();
  }
  archive.end();

  const filename = `${target.name.replace(/[^\w.-]+/g, "_") || "folder"}.zip`;

  return new Response(Readable.toWeb(output) as unknown as BodyInit, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
      "Referrer-Policy": "no-referrer",
    },
  });
}
