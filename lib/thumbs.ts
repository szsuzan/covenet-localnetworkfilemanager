import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import sharp from "sharp";
import { kindOf, type Kind } from "./kinds";
import { imageThumbLimit, videoThumbLimit } from "./limits";
import { isHidden } from "./paths";

function magickThumb(input: string, output: string) {
  return new Promise<void>((resolve, reject) => {
    execFile(
      "magick",
      [
        input,
        "-auto-orient",
        "-thumbnail", "480x360^",
        "-gravity", "center",
        "-extent", "480x360",
        "-quality", "82",
        output,
      ],
      { timeout: 30_000 },
      (error) => (error ? reject(error) : resolve()),
    );
  });
}

function ffmpegThumb(input: string, output: string) {
  return new Promise<void>((resolve, reject) => {
    execFile(
      "ffmpeg",
      [
        "-hide_banner", "-loglevel", "error", "-y",
        "-ss", "0.5",
        "-i", input,
        "-frames:v", "1",
        "-vf", "scale=480:-2",
        "-q:v", "3",
        output,
      ],
      { timeout: 30_000 },
      (error) => (error ? reject(error) : resolve()),
    );
  });
}

function pdfThumb(input: string, output: string) {
  const prefix = output.replace(/\.jpg$/i, "");
  return new Promise<void>((resolve, reject) => {
    execFile(
      "pdftoppm",
      ["-f", "1", "-l", "1", "-singlefile", "-scale-to", "480", "-jpeg", input, prefix],
      { timeout: 30_000 },
      (error) => (error ? reject(error) : resolve()),
    );
  }).then(async () => {
    await sharp(output)
      .resize(480, 360, { fit: "cover", position: "centre" })
      .jpeg({ quality: 82 })
      .toFile(`${output}.2`);
    fs.renameSync(`${output}.2`, output);
  });
}

/** Generate a JPEG thumbnail for an image, video or PDF. */
export async function createThumb(kind: Kind, input: string, output: string) {
  if (kind === "pdf") {
    await imageThumbLimit(() => pdfThumb(input, output));
    return;
  }
  if (kind === "image") {
    const ext = path.extname(input).toLowerCase();
    const magickFirst = [".heic", ".heif", ".tif", ".tiff"].includes(ext);
    await imageThumbLimit(async () => {
      if (magickFirst) {
        await magickThumb(input, output);
        return;
      }
      try {
        await sharp(input, { failOn: "none" })
          .rotate()
          .resize(480, 360, { fit: "cover", position: "centre" })
          .jpeg({ quality: 80, mozjpeg: true })
          .toFile(output);
      } catch {
        await magickThumb(input, output);
      }
    });
    return;
  }
  await videoThumbLimit(async () => {
    await ffmpegThumb(input, output);
    await sharp(output)
      .resize(480, 360, { fit: "cover" })
      .jpeg({ quality: 80 })
      .toFile(`${output}.2`);
    fs.renameSync(`${output}.2`, output);
  });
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
