import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { kindOf } from "./kinds";
import {
  resolveUserPath,
  TRASH_ROOT,
  uniqueDestination,
  virtualJoin,
  virtualParent,
} from "./paths";
import { pathSize } from "./usage";
import { recordOwner } from "./owners";

const META = "meta.json";
const ITEM = "item";

export type TrashMeta = {
  id: string;
  originalPath: string;
  name: string;
  ownerId: number;
  creatorId?: number | null;
  deletedAt: number;
};

export type TrashEntry = TrashMeta & {
  size: number;
  isDir: boolean;
  kind: string;
  scope: "public" | "private";
};

type TrashUser = { id: number; username: string };

function entryDir(id: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Invalid trash entry");
  const dir = path.join(TRASH_ROOT, id);
  const rel = path.relative(TRASH_ROOT, dir);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Invalid trash entry");
  }
  return dir;
}

function publicPath(originalPath: string) {
  return originalPath === "public" || originalPath.startsWith("public/");
}

export function canSee(meta: TrashMeta, user: TrashUser) {
  if (publicPath(meta.originalPath)) return true;
  return meta.originalPath.startsWith("private/") && meta.ownerId === user.id;
}

/** Permanent deletion: admin, or whoever created the item. */
export function canDeleteTrash(meta: TrashMeta, user: TrashUser & { role: string }) {
  if (user.role === "admin") return true;
  return (meta.creatorId ?? meta.ownerId) === user.id;
}

async function readMeta(dir: string): Promise<TrashMeta | null> {
  try {
    const parsed = JSON.parse(
      await fs.promises.readFile(path.join(dir, META), "utf8"),
    ) as TrashMeta;
    if (!parsed?.id || !parsed.originalPath || !parsed.deletedAt) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function move(src: string, dest: string) {
  try {
    await fs.promises.rename(src, dest);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await fs.promises.cp(src, dest, { recursive: true });
    await fs.promises.rm(src, { recursive: true, force: true });
  }
}

export async function moveToTrash(
  absSrc: string,
  originalPath: string,
  ownerId: number,
  creatorId?: number | null,
) {
  const id = `${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const dir = path.join(TRASH_ROOT, id);
  await fs.promises.mkdir(dir, { recursive: true });
  await move(absSrc, path.join(dir, ITEM));
  const meta: TrashMeta = {
    id,
    originalPath,
    name: path.basename(absSrc),
    ownerId,
    creatorId: creatorId ?? null,
    deletedAt: Date.now(),
  };
  await fs.promises.writeFile(path.join(dir, META), JSON.stringify(meta));
  return id;
}

/** Resolve the stored item of a trash entry for a thumbnail, after access check. */
export async function trashThumbSource(user: TrashUser, id: string) {
  const dir = entryDir(id);
  const meta = await readMeta(dir);
  if (!meta || !canSee(meta, user)) throw new Error("Trash entry not found");
  const item = path.join(dir, ITEM);
  if ((await fs.promises.lstat(item)).isSymbolicLink()) {
    throw new Error("Trash entry not found");
  }
  return { abs: item, name: meta.name };
}

export async function listTrash(user: TrashUser): Promise<TrashEntry[]> {
  let dirs: fs.Dirent[];
  try {
    dirs = await fs.promises.readdir(TRASH_ROOT, { withFileTypes: true });
  } catch {
    return [];
  }

  const entries: TrashEntry[] = [];
  for (const dirEntry of dirs) {
    if (!dirEntry.isDirectory()) continue;
    const dir = path.join(TRASH_ROOT, dirEntry.name);
    const meta = await readMeta(dir);
    if (!meta || !canSee(meta, user)) continue;
    const item = path.join(dir, ITEM);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(item);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    const size = stat.isDirectory() ? (await pathSize(item)).bytes : stat.size;
    entries.push({
      ...meta,
      size,
      isDir: stat.isDirectory(),
      kind: kindOf(meta.name, stat.isDirectory()),
      scope: publicPath(meta.originalPath) ? "public" : "private",
    });
  }
  entries.sort((a, b) => b.deletedAt - a.deletedAt);
  return entries;
}

export async function restoreTrash(user: TrashUser, id: string) {
  const dir = entryDir(id);
  const meta = await readMeta(dir);
  if (!meta || !canSee(meta, user)) throw new Error("Trash entry not found");

  const { abs: originalAbs } = resolveUserPath(user, meta.originalPath);
  const parent = path.dirname(originalAbs);
  await fs.promises.mkdir(parent, { recursive: true });
  const dest = uniqueDestination(parent, path.basename(originalAbs));
  await move(path.join(dir, ITEM), dest);
  await fs.promises.rm(dir, { recursive: true, force: true });

  const restored = virtualJoin(virtualParent(meta.originalPath), path.basename(dest));
  if (meta.creatorId) recordOwner(restored, meta.creatorId);

  return { path: restored };
}

export async function deleteTrashEntry(
  user: TrashUser & { role: string },
  id: string,
) {
  const dir = entryDir(id);
  const meta = await readMeta(dir);
  if (!meta || !canSee(meta, user)) throw new Error("Trash entry not found");
  if (!canDeleteTrash(meta, user)) {
    throw new Error("Only the owner or an admin can delete this");
  }
  await fs.promises.rm(dir, { recursive: true, force: true });
}

export async function emptyTrash() {
  const dirs = await fs.promises.readdir(TRASH_ROOT).catch(() => [] as string[]);
  let removed = 0;
  for (const name of dirs) {
    // Deleted-account archives are not trash entries; keep them for retention.
    if (/^\d+_private_/.test(name)) continue;
    try {
      await fs.promises.rm(path.join(TRASH_ROOT, name), {
        recursive: true,
        force: true,
      });
      removed += 1;
    } catch {
      /* ignore */
    }
  }
  return removed;
}

/** Remove archived deleted-account folders after the retention period. */
export async function purgeArchivedUsers(retentionDays: number) {
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const dirs = await fs.promises.readdir(TRASH_ROOT).catch(() => [] as string[]);
  let removed = 0;
  for (const name of dirs) {
    if (!/^\d+_private_/.test(name)) continue;
    const dir = path.join(TRASH_ROOT, name);
    const stamp = Number(name.split("_")[0]);
    const stat = await fs.promises.stat(dir).catch(() => null);
    const at = Number.isFinite(stamp) ? stamp : stat?.mtimeMs ?? Date.now();
    if (stat && at < cutoff) {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
      removed += 1;
    }
  }
  return removed;
}

export async function purgeExpiredTrash(retentionDays: number) {
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const dirs = await fs.promises.readdir(TRASH_ROOT).catch(() => [] as string[]);
  let removed = 0;
  for (const name of dirs) {
    const dir = path.join(TRASH_ROOT, name);
    const meta = await readMeta(dir);
    if (!meta) continue;
    if (meta.deletedAt < cutoff) {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
      removed += 1;
    }
  }
  return removed;
}
