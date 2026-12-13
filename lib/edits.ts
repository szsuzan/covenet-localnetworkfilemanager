import { db } from "./db";

export function moveEdits(from: string, to: string) {
  if (from === to) return;
  const prefix = `${from}/`;
  const rows = db()
    .prepare(
      `SELECT path, rotate, straighten, brightness, crop, updated_at
       FROM media_edits WHERE path = ? OR substr(path, 1, ?) = ?`,
    )
    .all(from, prefix.length, prefix) as Array<{
    path: string;
    rotate: number;
    straighten: number;
    brightness: number;
    crop: string;
    updated_at: number;
  }>;
  if (rows.length === 0) return;
  const insert = db().prepare(
    `INSERT OR REPLACE INTO media_edits
       (path, rotate, straighten, brightness, crop, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const remove = db().prepare("DELETE FROM media_edits WHERE path = ?");
  for (const row of rows) {
    insert.run(
      to + row.path.slice(from.length),
      row.rotate,
      row.straighten,
      row.brightness,
      row.crop,
      row.updated_at,
    );
    remove.run(row.path);
  }
}

export function forgetEdits(rel: string) {
  const prefix = `${rel}/`;
  db()
    .prepare("DELETE FROM media_edits WHERE path = ? OR substr(path, 1, ?) = ?")
    .run(rel, prefix.length, prefix);
}
