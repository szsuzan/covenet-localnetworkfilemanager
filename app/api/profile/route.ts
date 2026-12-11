import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail, originOk, safeError } from "@/lib/api";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { DATA_ROOT } from "@/lib/paths";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AVATAR_DIR = path.join(DATA_ROOT, "avatars");
const DATA_URL = /^data:image\/(png|jpe?g|webp);base64,/i;

export async function POST(req: NextRequest) {
  if (!originOk(req)) return fail("Bad origin", 403);
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);

  const body = (await req.json().catch(() => null)) as
    | { displayName?: unknown; bio?: unknown; avatar?: unknown; removeAvatar?: unknown }
    | null;

  const displayName =
    typeof body?.displayName === "string" ? body.displayName.trim().slice(0, 60) : null;
  const bio = typeof body?.bio === "string" ? body.bio.trim().slice(0, 300) : null;
  const avatarFile = path.join(AVATAR_DIR, `${user.id}.webp`);

  try {
    let avatarVersion = user.avatarVersion;
    if (body?.removeAvatar === true) {
      fs.rmSync(avatarFile, { force: true });
      avatarVersion += 1;
    } else if (typeof body?.avatar === "string" && body.avatar) {
      if (!DATA_URL.test(body.avatar)) return fail("Use a PNG, JPEG or WebP image");
      const buffer = Buffer.from(body.avatar.split(",")[1] || "", "base64");
      if (buffer.length === 0) return fail("Could not read that image");
      if (buffer.length > 4 * 1024 * 1024) return fail("Image must be under 4 MB");

      fs.mkdirSync(AVATAR_DIR, { recursive: true });
      const webp = await sharp(buffer, { failOn: "none" })
        .rotate()
        .resize(256, 256, { fit: "cover" })
        .webp({ quality: 82 })
        .toBuffer();
      fs.writeFileSync(avatarFile, webp);
      avatarVersion += 1;
    }

    db()
      .prepare("UPDATE users SET display_name = ?, bio = ?, avatar_ver = ? WHERE id = ?")
      .run(displayName || null, bio || null, avatarVersion, user.id);
    audit(user, "profile.update", displayName || user.username, req);

    return NextResponse.json({ ok: true, displayName: displayName || null, bio: bio || null, avatarVersion });
  } catch (error) {
    return fail(safeError(error, "Could not save your profile"), 400);
  }
}
