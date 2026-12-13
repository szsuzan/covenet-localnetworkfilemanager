import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail, originOk } from "@/lib/api";
import { duplicateGroups, hashedCount, scanHashes } from "@/lib/hashes";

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
  const { error } = await admin();
  if (error) return error;
  const result = await scanHashes();
  return NextResponse.json({ ...payload(result.scanned), pending: result.remaining });
}
