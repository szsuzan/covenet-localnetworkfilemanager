import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import sharp from "sharp";
import { kindOf, type Kind } from "./kinds";
import { imageThumbLimit, videoThumbLimit } from "./limits";
import { isHidden, relPath, THUMB_ROOT } from "./paths";

const THUMB_WIDTHS = [240, 480, 960] as const;
const THUMB_VERSION = "v4";

export type ThumbEdit = {
  rotate: number;
  straighten: number;
  brightness: number;
  crop: string;
  updatedAt: number;
};

function dims(width: number) {
  return { width, height: Math.round((width * 3) / 4) };
}

export function thumbWidth(raw: string | null | undefined) {
  const value = Number(raw);
  return (THUMB_WIDTHS as readonly number[]).includes(value) ? value : 480;
}

function magickThumb(input: string, output: string, width: number) {
  const { height } = dims(width);
  return new Promise<void>((resolve, reject) => {
    execFile(
      "magick",
      [
        input,
        "-auto-orient",
        "-thumbnail", `${width}x${height}^`,
        "-gravity", "center",
        "-extent", `${width}x${height}`,
        "-quality", "82",
        output,
      ],
      { timeout: 30_000 },
      (error) => (error ? reject(error) : resolve()),
    );
  });
}

function ffmpegThumb(input: string, output: string, width: number) {
  return new Promise<void>((resolve, reject) => {
    execFile(
      "ffmpeg",
      [
        "-hide_banner", "-loglevel", "error", "-y",
        "-ss", "0.5",
        "-i", input,
        "-frames:v", "1",
        "-vf", `scale=${width}:-2`,
        "-q:v", "3",
        output,
      ],
      { timeout: 30_000 },
      (error) => (error ? reject(error) : resolve()),
    );
  });
}

function pdfThumb(input: string, output: string, width: number) {
  const { height } = dims(width);
  const prefix = output.replace(/\.jpg$/i, "");
  return new Promise<void>((resolve, reject) => {
    execFile(
      "pdftoppm",
      ["-f", "1", "-l", "1", "-singlefile", "-scale-to", String(width), "-jpeg", input, prefix],
      { timeout: 30_000 },
      (error) => (error ? reject(error) : resolve()),
    );
  }).then(async () => {
    await sharp(output)
      .resize(width, height, { fit: "cover", position: "centre" })
      .jpeg({ quality: 82 })
      .toFile(`${output}.2`);
    fs.renameSync(`${output}.2`, output);
  });
}

/** Generate a JPEG thumbnail for an image, video or PDF at the requested width. */
async function createThumb(
  kind: Kind,
  input: string,
  output: string,
  width = 480,
) {
  const { height } = dims(width);
  if (kind === "pdf") {
    await imageThumbLimit(() => pdfThumb(input, output, width));
    return;
  }
  if (kind === "image") {
    const ext = path.extname(input).toLowerCase();
    const magickFirst = [".heic", ".heif", ".tif", ".tiff"].includes(ext);
    await imageThumbLimit(async () => {
      if (magickFirst) {
        await magickThumb(input, output, width);
        return;
      }
      try {
        await sharp(input, { failOn: "none" })
          .rotate()
          .resize(width, height, { fit: "cover", position: "centre" })
          .jpeg({ quality: 80, mozjpeg: true })
          .toFile(output);
      } catch {
        await magickThumb(input, output, width);
      }
    });
    return;
  }
  await videoThumbLimit(async () => {
    await ffmpegThumb(input, output, width);
    await sharp(output)
      .resize(width, height, { fit: "cover" })
      .jpeg({ quality: 80 })
      .toFile(`${output}.2`);
    fs.renameSync(`${output}.2`, output);
  });
}

/** Cache path for a thumbnail; callers use the same formula for pre-warming. */
/** Render an edited image into a thumbnail-sized JPEG. */
async function createEditedThumb(
  input: string,
  output: string,
  width: number,
  edit: ThumbEdit,
) {
  const { height } = dims(width);
  let image = sharp(input, { failOn: "none" }).rotate();
  if (edit.rotate) image = image.rotate(edit.rotate);
  if (edit.straighten) image = image.rotate(edit.straighten, { background: "#000" });
  if (edit.brightness !== 1) image = image.modulate({ brightness: edit.brightness });
  image = image.resize(width, height, { fit: "cover", position: "centre" });
  await image.jpeg({ quality: 80, mozjpeg: true }).toFile(output);
}

function thumbCachePath(
  abs: string,
  stat: fs.Stats,
  targetAbs: string,
  targetStat: fs.Stats,
  width: number,
  edit?: ThumbEdit,
) {
  // Keep the original 480 key so existing caches stay valid; other widths are
  // derived from the 480 image.
  const suffix = width === 480 ? "" : `|w${width}`;
  const editKey = edit ? `|e${edit.updatedAt}` : "";
  const key = crypto
    .createHash("sha1")
    .update(
      `${relPath(abs)}|${stat.size}|${stat.mtimeMs}|${relPath(targetAbs)}|${targetStat.size}|${targetStat.mtimeMs}|${THUMB_VERSION}${suffix}${editKey}`,
    )
    .digest("hex");
  return path.join(THUMB_ROOT, `${key}.jpg`);
}

const jobs = new Map<string, Promise<string>>();

/**
 * Return a cached thumbnail, generating it once if needed. Widths other than
 * 480 are derived from the 480 image, which keeps HEIC/PDF/video work to one
 * expensive decode and makes the responsive grid cheap.
 */
export async function ensureThumb(
  abs: string,
  stat: fs.Stats,
  targetAbs: string,
  targetStat: fs.Stats,
  kind: Kind,
  width = 480,
  edit?: ThumbEdit,
) {
  const cached = thumbCachePath(abs, stat, targetAbs, targetStat, width, edit);
  if (fs.existsSync(cached)) return cached;

  let job = jobs.get(cached);
  if (!job) {
    job = (async () => {
      const temp = `${cached}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp.jpg`;
      try {
        if (width === 480) {
          if (edit && kind === "image") {
            await imageThumbLimit(() => createEditedThumb(targetAbs, temp, 480, edit));
          } else {
            await createThumb(kind, targetAbs, temp, 480);
          }
        } else if (width === 960) {
          try {
            if (edit && kind === "image") {
              await imageThumbLimit(() => createEditedThumb(targetAbs, temp, 960, edit));
            } else {
              await createThumb(kind, targetAbs, temp, 960);
            }
          } catch {
            // HEIC without libheif, or a format that cannot render large:
            // upscale the 480 thumbnail instead of failing the image.
            const base = await ensureThumb(abs, stat, targetAbs, targetStat, kind, 480, edit);
            const { height } = dims(width);
            await sharp(base)
              .resize(width, height, { fit: "cover", position: "centre" })
              .jpeg({ quality: 80 })
              .toFile(temp);
          }
        } else {
          const base = await ensureThumb(abs, stat, targetAbs, targetStat, kind, 480, edit);
          const { height } = dims(width);
          await sharp(base)
            .resize(width, height, { fit: "cover", position: "centre" })
            .jpeg({ quality: 80 })
            .toFile(temp);
        }
        fs.renameSync(temp, cached);
        return cached;
      } catch (error) {
        fs.rmSync(temp, { force: true });
        fs.rmSync(`${temp}.2`, { force: true });
        throw error;
      }
    })();
    jobs.set(cached, job);
    void job.finally(() => jobs.delete(cached)).catch(() => {});
  }
  return job;
}

/** Find a representative image/video/PDF inside a folder (or nested folder). */
export async function findCover(
  dir: string,
  depth = 0,
): Promise<{ abs: string; kind: Kind } | null> {
  if (depth > 2) return null;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  let scanned = 0;
  for (const entry of entries) {
    if (scanned++ > 200) break;
    if (isHidden(entry.name) || entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await findCover(full, depth + 1);
      if (nested) return nested;
      continue;
    }
    if (!entry.isFile()) continue;
    const kind = kindOf(entry.name);
    if (kind === "image" || kind === "video" || kind === "pdf") {
      return { abs: full, kind };
    }
  }
  return null;
}
