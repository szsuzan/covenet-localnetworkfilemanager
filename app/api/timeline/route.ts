import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { kindOf } from "@/lib/kinds";
import { liveImageFor } from "@/lib/live";
import { isHidden, PRIVATE_ROOT, PUBLIC_ROOT, relPath, virtualJoin, type SpaceUser } from "@/lib/paths";
import { cachedMediaMeta, getMediaMeta } from "@/lib/mediaMeta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_SCAN = 2500;
const MAX_DEPTH = 8;
const CACHE_MS = 30_000;
const BUDGET_MS = 9000;

type Item = {
  name: string;
  path: string;
  isDir: false;
  size: number;
  mtime: number;
  kind: "image" | "video";
  takenAt: number | null;
  camera: string | null;
  width: number | null;
  height: number | null;
};

const cache = new Map<number, { at: number; data: unknown }>();

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);

  const fresh = new URL(req.url).searchParams.get("fresh") === "1";
  const hit = cache.get(user.id);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) {
    return NextResponse.json(hit.data);
  }

  const roots: Array<{ dir: string; virtual: string }> = [
    { dir: PUBLIC_ROOT, virtual: "public" },
    { dir: path.join(PRIVATE_ROOT, (user as SpaceUser).username), virtual: "private" },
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
    roots.push({
      dir: path.join(PRIVATE_ROOT, grant.owner, grant.path),
      virtual: ["shared", grant.owner, grant.path].join("/"),
    });
  }

  const files: Array<{ rel: string; abs: string; stat: fs.Stats; kind: "image" | "video" }> = [];
  const queue = roots.map((root) => ({ ...root, depth: 0 }));
  const seen = new Set<string>();
  let truncated = false;

  while (queue.length && files.length < MAX_SCAN) {
    const node = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(node.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= MAX_SCAN) {
        truncated = true;
        break;
      }
      if (isHidden(entry.name) || entry.isSymbolicLink()) continue;
      const full = path.join(node.dir, entry.name);
      if (entry.isDirectory()) {
        if (node.depth < MAX_DEPTH) {
          queue.push({ dir: full, virtual: virtualJoin(node.virtual, entry.name), depth: node.depth + 1 });
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const kind = kindOf(entry.name);
      if (kind !== "image" && kind !== "video") continue;
      if (kind === "video" && liveImageFor(full)) continue;
      const rel = virtualJoin(node.virtual, entry.name);
      if (seen.has(rel)) continue;
      seen.add(rel);
      try {
        const stat = await fs.promises.stat(full);
        files.push({ rel, abs: full, stat, kind });
      } catch {
        /* skip unreadable entries */
      }
    }
  }

  const started = Date.now();
  let indexing = false;
  const items: Item[] = [];
  for (const file of files) {
    let meta = cachedMediaMeta(relPath(file.abs));
    if (!meta) {
      if (Date.now() - started < BUDGET_MS) {
        meta = await getMediaMeta(relPath(file.abs), file.abs, file.stat);
      } else {
        indexing = true;
      }
    }
    items.push({
      name: path.basename(file.rel),
      path: file.rel,
      isDir: false,
      size: file.stat.size,
      mtime: Math.floor(file.stat.mtimeMs),
      kind: file.kind,
      takenAt: meta?.takenAt ?? null,
      camera: meta?.camera ?? null,
      width: meta?.width ?? null,
      height: meta?.height ?? null,
    });
  }

  items.sort(
    (a, b) => (b.takenAt ?? b.mtime) - (a.takenAt ?? a.mtime),
  );

  const data = { items, truncated, indexing, generatedAt: Date.now() };
  cache.set(user.id, { at: Date.now(), data });
  return NextResponse.json(data);
}
