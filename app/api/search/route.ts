import fs from "node:fs";
import path from "node:path";
import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { kindOf } from "@/lib/kinds";
import {
  isHidden,
  PRIVATE_ROOT,
  PUBLIC_ROOT,
  virtualJoin,
  type SpaceUser,
} from "@/lib/paths";
import { ownerFromMap, ownershipMap } from "@/lib/owners";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_RESULTS = 100;
const MAX_SCANNED = 20000;
const MAX_DEPTH = 8;

type ScanNode = { dir: string; virtual: string; depth: number };

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  const params = new URL(req.url).searchParams;
  const query = (params.get("q") || "").trim().toLowerCase();
  if (query.length < 2) return NextResponse.json({ items: [] });

  const type = params.get("type") || "";
  const sinceDays = Number(params.get("since")) || 0;
  const since = sinceDays > 0 ? Date.now() - sinceDays * 24 * 60 * 60 * 1000 : 0;

  const items: unknown[] = [];
  const owners = ownershipMap();
  let scanned = 0;
  const queue: ScanNode[] = [
    { dir: PUBLIC_ROOT, virtual: "public", depth: 0 },
    {
      dir: path.join(PRIVATE_ROOT, (user as SpaceUser).username),
      virtual: "private",
      depth: 0,
    },
  ];

  // Folders shared with this user are searchable too.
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

  while (queue.length && items.length < MAX_RESULTS && scanned < MAX_SCANNED) {
    const node = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(node.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (items.length >= MAX_RESULTS || scanned >= MAX_SCANNED) break;
      if (isHidden(entry.name) || entry.isSymbolicLink()) continue;
      scanned += 1;
      const full = path.join(node.dir, entry.name);
      const isDir = entry.isDirectory();
      if (isDir && node.depth < MAX_DEPTH) {
        queue.push({
          dir: full,
          virtual: virtualJoin(node.virtual, entry.name),
          depth: node.depth + 1,
        });
      }
      if (!entry.name.toLowerCase().includes(query)) continue;
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(full);
      } catch {
        continue;
      }
      const kind = kindOf(entry.name, isDir);
      if (type && kind !== type) continue;
      if (since && stat.mtimeMs < since) continue;
      const itemPath = virtualJoin(node.virtual, entry.name);
      items.push({
        name: entry.name,
        path: itemPath,
        isDir,
        size: isDir ? 0 : stat.size,
        mtime: Math.floor(stat.mtimeMs),
        kind,
        canDelete: node.virtual.startsWith("shared")
          ? false
          : node.virtual.startsWith("public")
            ? user.role === "admin" || ownerFromMap(owners, itemPath) === user.id
            : true,
      });
    }
  }

  return NextResponse.json({ items, truncated: items.length >= MAX_RESULTS });
}
