import fs from "node:fs";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail } from "@/lib/api";
import { resolveMediaPath } from "@/lib/albums";
import { createLimiter } from "@/lib/limits";
import { probe } from "@/lib/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const probeLimit = createLimiter(4);
const cache = new Map<
  string,
  { at: number; info: Awaited<ReturnType<typeof probe>> }
>();
const CACHE_MS = 5 * 60 * 1000;

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  const rel = new URL(req.url).searchParams.get("path") || "";
  try {
    const abs = resolveMediaPath(user, rel).abs;
    const stat = await fs.promises.stat(abs);
    if (!stat.isFile()) return fail("Not a file", 400);
    const key = `${abs}|${stat.size}|${stat.mtimeMs}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) {
      return NextResponse.json(hit.info);
    }
    const info = await probeLimit(() => probe(abs));
    cache.set(key, { at: Date.now(), info });
    if (cache.size > 500) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    if (!info) return fail("Could not read media", 415);
    return NextResponse.json(info);
  } catch {
    return fail("Not found", 404);
  }
}
