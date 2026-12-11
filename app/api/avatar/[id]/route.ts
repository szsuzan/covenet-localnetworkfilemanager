import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser } from "@/lib/api";
import { DATA_ROOT } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const user = await apiUser();
  if (!user) return new NextResponse(null, { status: 401 });

  const { id } = await context.params;
  if (!/^\d+$/.test(id)) return new NextResponse(null, { status: 404 });

  const file = path.join(DATA_ROOT, "avatars", `${id}.webp`);
  const data = await fs.promises.readFile(file).catch(() => null);
  if (!data) return new NextResponse(null, { status: 404 });

  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": "image/webp",
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
