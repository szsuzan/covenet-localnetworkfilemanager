import fs from "node:fs";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail, originOk } from "@/lib/api";
import { resolveMediaPath } from "@/lib/albums";
import { relPath } from "@/lib/paths";
import { cancelTranscode, canUseHls, grantHlsAccess, hlsKey, isKey, startTranscode } from "@/lib/transcode";
import { allowRequest } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!originOk(req)) return fail("Bad origin", 403);
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  if (!allowRequest(`hls:${user.id}`, 30, 60_000)) {
    return fail("Too many video requests. Try again shortly.", 429);
  }

  const body = (await req.json().catch(() => null)) as
    | { path?: string; start?: number }
    | null;
  const rel = body?.path || "";
  const start = Math.max(0, Math.floor(Number(body?.start) || 0));
  try {
    const { abs, virtual } = resolveMediaPath(user, rel);
    const stat = await fs.promises.stat(abs);
    if (!stat.isFile()) return fail("Not a file", 400);
    const key = hlsKey(relPath(abs), stat, start);
    const state = startTranscode(abs, key, start);
    if (state === "full") return fail("Video queue is full, try again shortly", 429);
    grantHlsAccess(key, user, virtual);
    return NextResponse.json({ key, state });
  } catch {
    return fail("Not found", 404);
  }
}

export async function DELETE(req: NextRequest) {
  if (!originOk(req)) return fail("Bad origin", 403);
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  const body = (await req.json().catch(() => null)) as { key?: string } | null;
  const key = body?.key || "";
  if (!isKey(key)) return fail("Invalid key", 400);
  if (!canUseHls(key, user)) return fail("Not found", 404);
  cancelTranscode(key);
  return NextResponse.json({ ok: true });
}
