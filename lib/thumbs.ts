import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import sharp from "sharp";
import type { Kind } from "./kinds";
import { imageThumbLimit, videoThumbLimit } from "./limits";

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
