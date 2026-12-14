import fs from "node:fs";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail, originOk, safeError } from "@/lib/api";
import { canDeletePath } from "@/lib/owners";
import { db } from "@/lib/db";
import { kindOf } from "@/lib/kinds";
import { relPath, resolveUserPath } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type EditRecipe = {
  rotate: number;
  straighten: number;
  brightness: number;
  crop: "none" | "square" | "4:3" | "16:9" | "3:2";
};

const CROPS = ["none", "square", "4:3", "16:9", "3:2"] as const;

/** Edits are a write: read-only accounts and read-only share recipients cannot save them. */
function mayEdit(user: { id: number; role: string; canUpload: boolean }, virtual: string) {
  if (!user.canUpload) return false;
  if (virtual.startsWith("private/")) return true;
  if (virtual.startsWith("public/")) return canDeletePath(user, virtual);
  return false;
}

function readEdit(abs: string): EditRecipe | null {
  const row = db()
    .prepare(
      "SELECT rotate, straighten, brightness, crop FROM media_edits WHERE path = ?",
    )
    .get(relPath(abs)) as EditRecipe | undefined;
  if (!row) return null;
  return {
    rotate: row.rotate,
    straighten: row.straighten,
    brightness: row.brightness,
    crop: row.crop,
  };
}

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  const rel = new URL(req.url).searchParams.get("path") || "";
  try {
    const { abs } = resolveUserPath(user, rel);
    if (!fs.existsSync(abs) || kindOf(abs) !== "image") return fail("Not an image", 400);
    return NextResponse.json({ edit: readEdit(abs) });
  } catch {
    return fail("Not found", 404);
  }
}

export async function POST(req: NextRequest) {
  if (!originOk(req)) return fail("Bad origin", 403);
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);

  const body = (await req.json().catch(() => null)) as
    | { path?: string; rotate?: number; straighten?: number; brightness?: number; crop?: string }
    | null;
  if (!body?.path) return fail("Missing path");

  try {
    const { abs, virtual } = resolveUserPath(user, body.path);
    if (!mayEdit(user, virtual)) return fail("You cannot edit this file", 403);
    if (!fs.existsSync(abs) || kindOf(abs) !== "image") return fail("Not an image", 400);
    const rotate = [0, 90, 180, 270].includes(Number(body.rotate)) ? Number(body.rotate) : 0;
    const straighten = Math.max(-45, Math.min(45, Number(body.straighten) || 0));
    const brightness = Math.max(0.5, Math.min(1.5, Number(body.brightness) || 1));
    const crop = CROPS.includes(body.crop as (typeof CROPS)[number])
      ? (body.crop as EditRecipe["crop"])
      : "none";

    const active = rotate !== 0 || straighten !== 0 || brightness !== 1 || crop !== "none";
    if (!active) {
      db().prepare("DELETE FROM media_edits WHERE path = ?").run(relPath(abs));
      return NextResponse.json({ edit: null });
    }

    db()
      .prepare(
        `INSERT OR REPLACE INTO media_edits (path, rotate, straighten, brightness, crop, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(relPath(abs), rotate, straighten, brightness, crop, Date.now());
    return NextResponse.json({ edit: { rotate, straighten, brightness, crop } });
  } catch (error) {
    return fail(safeError(error, "Could not save edits"));
  }
}

export async function DELETE(req: NextRequest) {
  if (!originOk(req)) return fail("Bad origin", 403);
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  const rel = new URL(req.url).searchParams.get("path") || "";
  try {
    const { abs, virtual } = resolveUserPath(user, rel);
    if (!mayEdit(user, virtual)) return fail("You cannot edit this file", 403);
    db().prepare("DELETE FROM media_edits WHERE path = ?").run(relPath(abs));
    return NextResponse.json({ ok: true });
  } catch {
    return fail("Not found", 404);
  }
}
