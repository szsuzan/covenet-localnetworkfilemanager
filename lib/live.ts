import fs from "node:fs";

/** The paired .mov next to an iPhone HEIC Live Photo, if present. */
export function liveVideoFor(abs: string) {
  const base = abs.replace(/\.[^.]+$/, "");
  for (const ext of [".mov", ".MOV", ".mp4", ".MP4"]) {
    const candidate = `${base}${ext}`;
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* try the next extension */
    }
  }
  return null;
}

export function hasLiveVideo(abs: string) {
  return Boolean(liveVideoFor(abs));
}

/** The HEIC/HEIF still for a paired Live Photo video, if present. */
export function liveImageFor(videoAbs: string) {
  const base = videoAbs.replace(/\.[^.]+$/, "");
  for (const ext of [".heic", ".HEIC", ".heif", ".HEIF"]) {
    const candidate = `${base}${ext}`;
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* try the next extension */
    }
  }
  return null;
}
