import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { db } from "./db";
import { isHidden, PRIVATE_ROOT, PUBLIC_ROOT, virtualJoin } from "./paths";

const SCAN_BUDGET_MS = 8000;
const SCAN_MAX_FILES = 40;
const MAX_SCAN_ENTRIES = 20_000;

export type DuplicateGroup = {
  hash: string;
  size: number;
  paths: string[];
};

type HashRow = { path: string; size: number; mtime: number; hash: string };

function cached(rel: string, stat: fs.Stats) {
  return db()
    .prepare("SELECT path, size, mtime, hash FROM file_hashes WHERE path = ?")
    .get(rel) as HashRow | undefined;
}

export async function hashFile(abs: string) {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(abs, { highWaterMark: 1024 * 1024 });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export async function recordHash(rel: string, abs: string, stat: fs.Stats) {
  const digest = await hashFile(abs);
  db()
    .prepare(
      `INSERT OR REPLACE INTO file_hashes (path, size, mtime, hash, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(rel, stat.size, Math.floor(stat.mtimeMs), digest, Date.now());
  return digest;
}

export function moveHashes(from: string, to: string) {
  if (from === to) return;
  const prefix = `${from}/`;
  const rows = db()
    .prepare(
      `SELECT path, size, mtime, hash FROM file_hashes
       WHERE path = ? OR substr(path, 1, ?) = ?`,
    )
    .all(from, prefix.length, prefix) as HashRow[];
  if (rows.length === 0) return;
  const insert = db().prepare(
    `INSERT OR REPLACE INTO file_hashes (path, size, mtime, hash, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const remove = db().prepare("DELETE FROM file_hashes WHERE path = ?");
  for (const row of rows) {
    insert.run(to + row.path.slice(from.length), row.size, row.mtime, row.hash, Date.now());
    remove.run(row.path);
  }
}

export function forgetHashes(rel: string) {
  const prefix = `${rel}/`;
  db()
    .prepare("DELETE FROM file_hashes WHERE path = ? OR substr(path, 1, ?) = ?")
    .run(rel, prefix.length, prefix);
}

export function duplicateGroups(): DuplicateGroup[] {
  const rows = db()
    .prepare(
      `SELECT h.path, h.size, h.hash
       FROM file_hashes h
       JOIN (
         SELECT hash, size FROM file_hashes
         GROUP BY hash, size HAVING COUNT(*) > 1
         ORDER BY size DESC LIMIT 200
       ) d ON d.hash = h.hash AND d.size = h.size
       ORDER BY h.size DESC, h.hash, h.path`,
    )
    .all() as Array<{ path: string; size: number; hash: string }>;

  const groups = new Map<string, DuplicateGroup>();
  for (const row of rows) {
    const key = `${row.hash}|${row.size}`;
    const group = groups.get(key) ?? { hash: row.hash, size: row.size, paths: [] };
    group.paths.push(row.path);
    groups.set(key, group);
  }
  return Array.from(groups.values());
}

export function hashedCount() {
  return (db().prepare("SELECT COUNT(*) AS c FROM file_hashes").get() as { c: number }).c;
}

/** Hash uncached files in short batches so the admin request stays responsive. */
export async function scanHashes() {
  const roots: Array<{ dir: string; virtual: string }> = [
    { dir: PUBLIC_ROOT, virtual: "public" },
  ];
  const users = db().prepare("SELECT username FROM users").all() as Array<{ username: string }>;
  for (const row of users) {
    roots.push({
      dir: path.join(PRIVATE_ROOT, row.username),
      virtual: `private/${row.username}`,
    });
  }

  const started = Date.now();
  let scanned = 0;
  let remaining = 0;
  let entries = 0;
  const queue = roots.map((root) => ({ ...root, depth: 0 }));

  while (queue.length && Date.now() - started < SCAN_BUDGET_MS) {
    const node = queue.shift()!;
    let listing: fs.Dirent[];
    try {
      listing = await fs.promises.readdir(node.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of listing) {
      if (Date.now() - started >= SCAN_BUDGET_MS || scanned >= SCAN_MAX_FILES) break;
      if (++entries > MAX_SCAN_ENTRIES) break;
      if (isHidden(entry.name) || entry.isSymbolicLink()) continue;
      const full = path.join(node.dir, entry.name);
      if (entry.isDirectory()) {
        if (node.depth < 12) {
          queue.push({
            dir: full,
            virtual: virtualJoin(node.virtual, entry.name),
            depth: node.depth + 1,
          });
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = virtualJoin(node.virtual, entry.name);
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(full);
      } catch {
        continue;
      }
      const hit = cached(rel, stat);
      if (hit && hit.size === stat.size && hit.mtime === Math.floor(stat.mtimeMs)) continue;
      if (Date.now() - started >= SCAN_BUDGET_MS || scanned >= SCAN_MAX_FILES) {
        remaining += 1;
        continue;
      }
      try {
        await recordHash(rel, full, stat);
        scanned += 1;
      } catch {
        remaining += 1;
      }
    }
  }

  return { scanned, remaining, hashed: hashedCount() };
}
