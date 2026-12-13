import fs from "node:fs";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail } from "@/lib/api";
import { resolveMediaPath } from "@/lib/albums";
import { kindOf } from "@/lib/kinds";
import { relPath } from "@/lib/paths";
import { getMediaMeta } from "@/lib/mediaMeta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);

  const rel = new URL(req.url).searchParams.get("path") || "";
  try {
    const { abs } = resolveMediaPath(user, rel);
    const stat = await fs.promises.stat(abs);
    if (!stat.isFile()) return fail("Not a file", 400);
    const kind = kindOf(abs);
    if (kind !== "image" && kind !== "video") return fail("No metadata", 400);
    return NextResponse.json(await getMediaMeta(relPath(abs), abs, stat));
  } catch {
    return fail("Not found", 404);
  }
}
