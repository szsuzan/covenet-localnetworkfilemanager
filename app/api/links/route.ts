import { NextResponse, type NextRequest } from "next/server";
import QRCode from "qrcode";
import { apiUser, fail, originOk, safeError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { createLink, listAllLinks, listLinks, revokeLink } from "@/lib/links";
import { linkOriginForRequest } from "@/lib/linkOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  const target = new URL(req.url).searchParams.get("path");
  try {
    return NextResponse.json({
      links: target ? listLinks(user, target) : listAllLinks(user),
      origin: linkOriginForRequest(req) || null,
    });
  } catch (error) {
    return fail(safeError(error, "Could not load links"));
  }
}

export async function POST(req: NextRequest) {
  if (!originOk(req)) return fail("Bad origin", 403);
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);

  const body = (await req.json().catch(() => null)) as
    | { action?: string; path?: string; hours?: number; id?: number }
    | null;
  if (!body?.action) return fail("Missing action");

  try {
    if (body.action === "create") {
      if (!body.path) return fail("Missing path");
      const hours = Number(body.hours);
      const link = createLink(user, body.path, hours);
      const origin = linkOriginForRequest(req);
      audit(user, "link.create", `${body.path} · ${hours}h`, req);
      const absolute = origin ? `${origin}${link.url}` : link.url;
      const qr = absolute.startsWith("http")
        ? await QRCode.toDataURL(absolute, { margin: 1, width: 240 })
        : null;
      return NextResponse.json({
        id: link.id,
        url: absolute,
        qr,
        expiresAt: link.expiresAt,
        links: listLinks(user, body.path),
      });
    }
    if (body.action === "revoke") {
      if (!Number.isInteger(body.id)) return fail("Missing link id");
      revokeLink(user, Number(body.id));
      audit(user, "link.revoke", `#${body.id}`, req);
      return NextResponse.json({ ok: true });
    }
    return fail("Unknown action");
  } catch (error) {
    return fail(safeError(error, "Link operation failed"));
  }
}
