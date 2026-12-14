import fs from "node:fs";
import path from "node:path";
import { db } from "./db";
import { kindOf } from "./kinds";
import {
  isHidden,
  PRIVATE_ROOT,
  PUBLIC_ROOT,
  virtualJoin,
  type SpaceUser,
} from "./paths";
import { ownerFromMap, ownershipMap } from "./owners";
import { liveImageFor } from "./live";

export type SearchEntry = {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mtime: number;
  kind: string;
  canDelete: boolean;
};

const MAX_ENTRIES = 50_000;
const MAX_DEPTH = 10;
const TTL_MS = 60_000;
const cache = new Map<number, { at: number; entries: SearchEntry[] }>();

export function invalidateSearchIndex(userId?: number) {
  if (userId) cache.delete(userId);
  else cache.clear();
}

/** Search metadata for one user, refreshed at most once a minute. */
export async function searchEntries(user: {
  id: number;
  username: string;
  role: string;
}): Promise<SearchEntry[]> {
  const hit = cache.get(user.id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.entries;

  const owners = ownershipMap();
  const entries: SearchEntry[] = [];
  const queue: Array<{ dir: string; virtual: string; depth: number }> = [
    { dir: PUBLIC_ROOT, virtual: "public", depth: 0 },
    { dir: path.join(PRIVATE_ROOT, (user as SpaceUser).username), virtual: "private", depth: 0 },
  ];
  const grants = db()
    .prepare(
      `SELECT s.path AS path, owner.username AS owner
       FROM shares s
       JOIN users owner ON owner.id = s.owner_id
       JOIN users grantee ON grantee.id = s.grantee_id
       WHERE grantee.username = ? AND s.permission = 'read'`,
    )
    .all((user as SpaceUser).username) as Array<{ path: string; owner: string }>;
  for (const grant of grants) {
    queue.push({
      dir: path.join(PRIVATE_ROOT, grant.owner, grant.path),
      virtual: ["shared", grant.owner, grant.path].join("/"),
      depth: 0,
    });
  }

  while (queue.length && entries.length < MAX_ENTRIES) {
    const node = queue.shift()!;
    let children: fs.Dirent[];
    try {
      children = await fs.promises.readdir(node.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of children) {
      if (entries.length >= MAX_ENTRIES) break;
      if (isHidden(entry.name) || entry.isSymbolicLink()) continue;
      const full = path.join(node.dir, entry.name);
      const isDir = entry.isDirectory();
      if (isDir && node.depth < MAX_DEPTH) {
        queue.push({
          dir: full,
          virtual: virtualJoin(node.virtual, entry.name),
          depth: node.depth + 1,
        });
      }
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(full);
      } catch {
        continue;
      }
      const itemPath = virtualJoin(node.virtual, entry.name);
      const kind = kindOf(entry.name, isDir);
      if (!isDir && kind === "video" && liveImageFor(full)) continue;
      entries.push({
        name: entry.name,
        path: itemPath,
        isDir,
        size: isDir ? 0 : stat.size,
        mtime: Math.floor(stat.mtimeMs),
        kind,
        canDelete: node.virtual.startsWith("shared")
          ? false
          : node.virtual.startsWith("public")
            ? user.role === "admin" ||
              ownerFromMap(owners, itemPath) === user.id
            : true,
      });
    }
  }

  cache.set(user.id, { at: Date.now(), entries });
  if (cache.size > 200) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  return entries;
}
