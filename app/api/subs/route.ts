import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail } from "@/lib/api";
import { resolveMediaPath } from "@/lib/albums";
import { kindOf } from "@/lib/kinds";
import { resolveUserPath } from "@/lib/paths";
import { readSubtitle, sidecarSubs } from "@/lib/subs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);

  const url = new URL(req.url);
  const rel = url.searchParams.get("path") || "";
  const sub = url.searchParams.get("sub");
  if (!rel || kindOf(rel) !== "video") return fail("Not found", 404);

  try {
    const { abs } = resolveMediaPath(user, rel);
    const tracks = await sidecarSubs(abs);

    if (!sub) {
      return NextResponse.json({
        tracks: tracks.map((track) => ({
          ...track,
          src: `/api/subs?path=${encodeURIComponent(rel)}&sub=${encodeURIComponent(track.name)}`,
        })),
      });
    }

    const match = tracks.find((track) => track.name === sub);
    if (!match) return fail("Not found", 404);
    const body = await readSubtitle(path.join(path.dirname(abs), match.name));
    if (body === null) return fail("Not found", 404);
    return new NextResponse(body, {
      headers: {
        "Content-Type": "text/vtt; charset=utf-8",
        "Cache-Control": "private, max-age=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return fail("Not found", 404);
  }
}
