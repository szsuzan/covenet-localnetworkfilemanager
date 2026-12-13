import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail } from "@/lib/api";
import { kindOf } from "@/lib/kinds";
import { liveVideoFor } from "@/lib/live";
import { resolveUserPath, virtualParent } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  const rel = new URL(req.url).searchParams.get("path") || "";
  try {
    const { abs } = resolveUserPath(user, rel);
    if (!fs.existsSync(abs) || kindOf(abs) !== "image") return fail("Not an image", 400);
    const video = liveVideoFor(abs);
    if (!video || !fs.statSync(video).isFile()) return fail("No motion photo", 404);
    const videoPath = path.posix.join(virtualParent(rel), path.basename(video));
    return NextResponse.json({ videoPath });
  } catch {
    return fail("Not found", 404);
  }
}
