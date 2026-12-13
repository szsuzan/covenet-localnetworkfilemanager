import fs from "node:fs";
import path from "node:path";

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

export function companionName(abs: string) {
  const video = liveVideoFor(abs);
  return video ? path.basename(video) : null;
}
