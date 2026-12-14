import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser } from "@/lib/api";
import { kindOf } from "@/lib/kinds";
import { assertName, relPath, resolveUserPath, uniqueDestination } from "@/lib/paths";
import { ensureThumb } from "@/lib/thumbs";
import { getMediaMeta } from "@/lib/mediaMeta";
import { recordHash } from "@/lib/hashes";
import { allowRequest } from "@/lib/rateLimit";
import { quotaError } from "@/lib/quota";
import { invalidateSearchIndex } from "@/lib/searchIndex";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_FILE_BYTES = 512 * 1024 * 1024;
const MAX_FILES = 20;

function redirect(req: NextRequest, target: string) {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "localhost";
  const proto = req.headers.get("x-forwarded-proto") || "https";
  return NextResponse.redirect(new URL(target, `${proto}://${host}`), 303);
}

export async function GET(req: NextRequest) {
  return redirect(req, "/files");
}

/** Android/PWA share target: save shared photos/videos into Private/Shared. */
export async function POST(req: NextRequest) {
  const user = await apiUser();
  if (!user) return redirect(req, "/login");
  if (!allowRequest(`share:${user.id}`, 60, 60_000)) {
    return redirect(req, "/files?share=too-many");
  }

  const declared = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > 1024 * 1024 * 1024) {
    return redirect(req, "/files?share=too-large");
  }

  const form = await req.formData().catch(() => null);
  if (!form) return redirect(req, "/files?share=failed");

  const files = form
    .getAll("files")
    .filter((value): value is File => value instanceof File)
    .slice(0, MAX_FILES);
  if (files.length === 0) return redirect(req, "/files");

  const total = files.reduce((sum, file) => sum + (file.size || 0), 0);
  const overQuota = await quotaError(user, total);
  if (overQuota) return redirect(req, "/files?share=quota");

  try {
    const { abs: dir } = resolveUserPath(user, "private/Shared");
    await fs.promises.mkdir(dir, { recursive: true });

    for (const file of files) {
      if (!file.size || file.size > MAX_FILE_BYTES) continue;
      let name = file.name;
      try {
        assertName(name);
      } catch {
        const ext = path.extname(name || "").slice(0, 10).replace(/[^a-z0-9.]/gi, "");
        name = `shared-${Date.now()}${ext || ""}`;
      }
      const dest = uniqueDestination(dir, name);
      await fs.promises.writeFile(dest, Buffer.from(await file.arrayBuffer()));
      const stat = fs.statSync(dest);
      const kind = kindOf(path.basename(dest));
      if (kind === "image" || kind === "video" || kind === "pdf") {
        void ensureThumb(dest, stat, dest, stat, kind, 480).catch(() => {});
      }
      if (kind === "image" || kind === "video") {
        void getMediaMeta(relPath(dest), dest, stat).catch(() => {});
      }
      void recordHash(relPath(dest), dest, stat).catch(() => {});
    }
    invalidateSearchIndex();
    return redirect(req, "/files?path=private%2FShared");
  } catch {    return redirect(req, "/files?share=failed");
  }
}
