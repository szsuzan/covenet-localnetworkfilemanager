import { NextResponse, type NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { apiUser, fail, originOk } from "@/lib/api";
import { db } from "@/lib/db";
import { duplicateGroups, hashedCount, scanHashes } from "@/lib/hashes";
import { STORAGE_ROOT } from "@/lib/paths";
import { allowRequest } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function admin() {
  const user = await apiUser();
  if (!user) return { error: fail("Not signed in", 401) };
  if (user.role !== "admin") return { error: fail("Admin only", 403) };
  return { user };
}

function payload(scanned = 0) {
  return {
    groups: duplicateGroups(),
    hashed: hashedCount(),
    scanned,
  };
}

export async function GET() {
  const { error } = await admin();
  if (error) return error;
  return NextResponse.json(payload());
}

export async function POST(req: NextRequest) {
  if (!originOk(req)) return fail("Bad origin", 403);
  const { error, user } = await admin();
  if (error) return error;
  if (!allowRequest(`dupes:${user.id}`, 10, 60_000)) {
    return fail("Too many scans. Try again shortly.", 429);
  }
  const body = (await req.json().catch(() => null)) as
    | { action?: string; hash?: string; keep?: string }
    | null;

  if (body?.action === "delete") {
    if (!body.hash || !body.keep) return fail("Missing hash or keep path");
    const rows = db()
      .prepare("SELECT path FROM file_hashes WHERE hash = ?")
      .all(body.hash) as Array<{ path: string }>;
    if (!rows.some((row) => row.path === body.keep)) {
      return fail("Keep path is not part of this duplicate group", 400);
    }
    let deleted = 0;
    for (const row of rows) {
      if (row.path === body.keep) continue;
      const abs = path.resolve(STORAGE_ROOT, row.path);
      if (!abs.startsWith(STORAGE_ROOT + path.sep)) continue;
      const stat = await fs.promises.lstat(abs).catch(() => null);
      if (!stat?.isFile()) continue;
      await fs.promises.rm(abs, { force: true }).catch(() => {});
      db().prepare("DELETE FROM file_hashes WHERE path = ?").run(row.path);
      db().prepare("DELETE FROM media_meta WHERE path = ?").run(row.path);
      db().prepare("DELETE FROM media_edits WHERE path = ?").run(row.path);
      if (row.path.startsWith("Public/")) {
        db()
          .prepare("DELETE FROM public_owners WHERE path = ?")
          .run(`public/${row.path.slice("Public/".length)}`);
      }
      deleted += 1;
    }
    return NextResponse.json({ ...payload(), deleted });
  }

  const result = await scanHashes();
  return NextResponse.json({ ...payload(result.scanned), pending: result.remaining });
}
