import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { fail } from "@/lib/api";
import { kindOf } from "@/lib/kinds";
import { resolveLink } from "@/lib/links";
import { readSubtitle, sidecarSubs } from "@/lib/subs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  const url = new URL(req.url);
  const sub = url.searchParams.get("sub") || "";

  try {
    const target = resolveLink(token, url.searchParams.get("p"));
    if (target.isDir || kindOf(target.name) !== "video") return fail("Not found", 404);

    const tracks = await sidecarSubs(target.abs);
    const match = tracks.find((track) => track.name === sub);
    if (!match) return fail("Not found", 404);

    const body = await readSubtitle(path.join(path.dirname(target.abs), match.name));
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
