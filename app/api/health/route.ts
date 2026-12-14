import fs from "node:fs";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { STORAGE_ROOT } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    db().prepare("SELECT 1 AS ok").get();
    const storage = await fs.promises.stat(STORAGE_ROOT);
    if (!storage.isDirectory()) throw new Error("storage missing");
    return NextResponse.json(
      { ok: true, at: Date.now() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { ok: false, at: Date.now() },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
