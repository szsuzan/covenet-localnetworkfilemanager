import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import sharp from "sharp";
import exifr from "exifr";
import { db } from "./db";
import { kindOf } from "./kinds";

export type MediaMeta = {
  path: string;
  size: number;
  mtime: number;
  takenAt: number | null;
  camera: string | null;
  width: number | null;
  height: number | null;
  kind: "image" | "video";
};

type MetaRow = {
  path: string;
  size: number;
  mtime: number;
  taken_at: number | null;
  camera: string | null;
  width: number | null;
  height: number | null;
  kind: string;
};

const EXIF_TAGS = ["DateTimeOriginal", "CreateDate", "ModifyDate", "Make", "Model"];

function readRow(rel: string) {
  return db()
    .prepare(
      `SELECT path, size, mtime, taken_at, camera, width, height, kind
       FROM media_meta WHERE path = ?`,
    )
    .get(rel) as MetaRow | undefined;
}

function fromRow(row: MetaRow): MediaMeta {
  return {
    path: row.path,
    size: row.size,
    mtime: row.mtime,
    takenAt: row.taken_at,
    camera: row.camera,
    width: row.width,
    height: row.height,
    kind: row.kind === "video" ? "video" : "image",
  };
}

function upsert(meta: MediaMeta) {
  db()
    .prepare(
      `INSERT OR REPLACE INTO media_meta
         (path, size, mtime, taken_at, camera, width, height, kind, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      meta.path,
      meta.size,
      meta.mtime,
      meta.takenAt,
      meta.camera,
      meta.width,
      meta.height,
      meta.kind,
      Date.now(),
    );
}

async function imageMeta(abs: string) {
  let width: number | null = null;
  let height: number | null = null;
  try {
    const probe = await sharp(abs).metadata();
    width = probe.width ?? null;
    height = probe.height ?? null;
  } catch {
    /* not every format can be probed here */
  }

  let exif: Record<string, unknown> | null = null;
  const buffer = await fs.promises.readFile(abs).catch(() => null);
  if (buffer) {
    try {
      exif = (await exifr.parse(buffer, {
        pick: EXIF_TAGS,
        reviveValues: true,
      })) as Record<string, unknown> | null;
    } catch {
      /* HEIC/RAW may need the sharp EXIF block */
    }
  }
  if (!exif && buffer) {
    try {
      const probe = await sharp(buffer).metadata();
      if (probe.exif) {
        exif = (await exifr.parse(probe.exif, {
          pick: EXIF_TAGS,
          reviveValues: true,
        })) as Record<string, unknown> | null;
      }
    } catch {
      /* no readable EXIF */
    }
  }

  const rawDate = exif?.DateTimeOriginal || exif?.CreateDate || exif?.ModifyDate;
  const date = rawDate instanceof Date ? rawDate : null;
  const camera =
    [exif?.Make, exif?.Model]
      .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
      .join(" ")
      .trim() || null;

  return {
    takenAt: date && !Number.isNaN(date.getTime()) ? date.getTime() : null,
    camera,
    width,
    height,
  };
}

async function videoMeta(abs: string) {
  const json = await new Promise<string>((resolve, reject) => {
    execFile(
      "ffprobe",
      [
        "-v", "error",
        "-print_format", "json",
        "-show_entries", "format_tags=creation_time:stream=width,height",
        abs,
      ],
      { timeout: 15_000, maxBuffer: 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  }).catch(() => "");
  if (!json) return { takenAt: null, camera: null, width: null, height: null };

  try {
    const parsed = JSON.parse(json) as {
      format?: { tags?: { creation_time?: string } };
      streams?: Array<{ width?: number; height?: number }>;
    };
    const created = parsed.format?.tags?.creation_time;
    const takenAt = created ? Date.parse(created) : NaN;
    const stream = parsed.streams?.find((item) => item.width && item.height);
    return {
      takenAt: Number.isFinite(takenAt) ? takenAt : null,
      camera: null,
      width: stream?.width ?? null,
      height: stream?.height ?? null,
    };
  } catch {
    return { takenAt: null, camera: null, width: null, height: null };
  }
}

/** Read or refresh cached EXIF/video metadata for a media file. */
export async function getMediaMeta(
  rel: string,
  abs: string,
  stat: fs.Stats,
): Promise<MediaMeta> {
  const size = stat.size;
  const mtime = Math.floor(stat.mtimeMs);
  const kind = kindOf(path.basename(abs)) === "video" ? "video" : "image";

  const row = readRow(rel);
  if (row && row.size === size && row.mtime === mtime) return fromRow(row);

  const info = kind === "video" ? await videoMeta(abs) : await imageMeta(abs);
  const meta: MediaMeta = { path: rel, size, mtime, kind, ...info };
  try {
    upsert(meta);
  } catch {
    /* a read-only/DB race must not break the listing */
  }
  return meta;
}

export function cachedMediaMeta(rel: string): MediaMeta | null {
  const row = readRow(rel);
  return row ? fromRow(row) : null;
}

/** Keep metadata keys in sync after a rename or move. */
export function moveMediaMeta(from: string, to: string) {
  if (from === to) return;
  const prefix = `${from}/`;
  const rows = db()
    .prepare(
      `SELECT path, size, mtime, taken_at, camera, width, height, kind
       FROM media_meta WHERE path = ? OR substr(path, 1, ?) = ?`,
    )
    .all(from, prefix.length, prefix) as MetaRow[];
  if (rows.length === 0) return;

  const insert = db().prepare(
    `INSERT OR REPLACE INTO media_meta
       (path, size, mtime, taken_at, camera, width, height, kind, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const remove = db().prepare("DELETE FROM media_meta WHERE path = ?");
  for (const row of rows) {
    insert.run(
      to + row.path.slice(from.length),
      row.size,
      row.mtime,
      row.taken_at,
      row.camera,
      row.width,
      row.height,
      row.kind,
      Date.now(),
    );
    remove.run(row.path);
  }
}

export function forgetMediaMeta(rel: string) {
  const prefix = `${rel}/`;
  db()
    .prepare("DELETE FROM media_meta WHERE path = ? OR substr(path, 1, ?) = ?")
    .run(rel, prefix.length, prefix);
}
