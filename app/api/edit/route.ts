import fs from "node:fs";
import { NextResponse, type NextRequest } from "next/server";
import sharp from "sharp";
import { apiUser, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { kindOf } from "@/lib/kinds";
import { createLimiter } from "@/lib/limits";
import { allowRequest } from "@/lib/rateLimit";
import { relPath, resolveUserPath } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const renderLimit = createLimiter(2);

type Recipe = {
  rotate: number;
  straighten: number;
  brightness: number;
  crop: "none" | "square" | "4:3" | "16:9" | "3:2";
};

const CROPS: Record<Exclude<Recipe["crop"], "none">, [number, number]> = {
  square: [2000, 2000],
  "4:3": [2400, 1800],
  "16:9": [2400, 1350],
  "3:2": [2400, 1600],
};

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  if (!allowRequest(`edit:${user.id}`, 60, 60_000)) {
    return fail("Too many edit requests. Try again shortly.", 429);
  }
  const rel = new URL(req.url).searchParams.get("path") || "";

  try {
    const { abs } = resolveUserPath(user, rel);
    if (!fs.existsSync(abs) || kindOf(abs) !== "image") return fail("Not an image", 400);

    const row = db()
      .prepare("SELECT rotate, straighten, brightness, crop FROM media_edits WHERE path = ?")
      .get(relPath(abs)) as Recipe | undefined;
    if (!row) return fail("No edits", 404);

    let image = sharp(abs, { failOn: "none" }).rotate();
    if (row.rotate) image = image.rotate(row.rotate);
    if (row.straighten) {
      image = image.rotate(row.straighten, { background: "#000" });
    }
    if (row.brightness !== 1) image = image.modulate({ brightness: row.brightness });
    if (row.crop !== "none" && CROPS[row.crop]) {
      const [width, height] = CROPS[row.crop];
      image = image.resize(width, height, { fit: "cover", position: "centre" });
    } else {
      image = image.resize({
        width: 2400,
        height: 2400,
        fit: "inside",
        withoutEnlargement: true,
      });
    }

    const buffer = await renderLimit(() => image.jpeg({ quality: 88 }).toBuffer());
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(buffer.length),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Robots-Tag": "noindex",
      },
    });
  } catch {
    return fail("Could not apply edits", 415);
  }
}
