import { db } from "./db";

/**
 * Ownership of Public items. Private items already belong to one user, and
 * shared folders are read-only, so only Public needs a creator record.
 * The nearest ancestor record is inherited, e.g. a copied folder's contents.
 */

const PUBLIC = "public/";

export function recordOwner(rel: string, userId: number) {
  if (!rel.startsWith(PUBLIC)) return;
  db()
    .prepare(
      `INSERT INTO public_owners (path, owner_id, created_at) VALUES (?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET owner_id = excluded.owner_id`,
    )
    .run(rel, userId, Date.now());
}

export function forgetOwner(rel: string) {
  if (!rel.startsWith(PUBLIC)) return;
  const prefix = `${rel}/`;
  db()
    .prepare(`DELETE FROM public_owners WHERE path = ? OR substr(path, 1, ?) = ?`)
    .run(rel, prefix.length, prefix);
}

/** Follow a rename/move, or drop the record when the item leaves Public. */
export function moveOwner(from: string, to: string, userId: number) {
  if (!from.startsWith(PUBLIC)) {
    recordOwner(to, userId);
    return;
  }
  if (!to.startsWith(PUBLIC)) {
    forgetOwner(from);
    return;
  }
  const prefix = `${from}/`;
  const rows = db()
    .prepare(
      `SELECT path, owner_id FROM public_owners
       WHERE path = ? OR substr(path, 1, ?) = ?`,
    )
    .all(from, prefix.length, prefix) as Array<{ path: string; owner_id: number }>;
  const insert = db().prepare(
    `INSERT OR REPLACE INTO public_owners (path, owner_id, created_at) VALUES (?, ?, ?)`,
  );
  const remove = db().prepare("DELETE FROM public_owners WHERE path = ?");
  for (const row of rows) {
    insert.run(to + row.path.slice(from.length), row.owner_id, Date.now());
    remove.run(row.path);
  }
}

export function ownershipMap(): Map<string, number> {
  const rows = db()
    .prepare("SELECT path, owner_id FROM public_owners")
    .all() as Array<{ path: string; owner_id: number }>;
  return new Map(rows.map((row) => [row.path, row.owner_id]));
}

/** Exact record first, then the nearest ancestor inside Public. */
export function ownerFromMap(map: Map<string, number>, rel: string): number | null {
  let current = rel;
  while (current && current !== "public") {
    const owner = map.get(current);
    if (owner !== undefined) return owner;
    const cut = current.lastIndexOf("/");
    if (cut < 0) break;
    current = current.slice(0, cut);
  }
  return null;
}

export function ownerOf(rel: string): number | null {
  return ownerFromMap(ownershipMap(), rel);
}

/** Admin can delete anything; private is already owner-only; shared is read-only. */
export function canDeletePath(user: { id: number; role: string }, rel: string) {
  if (user.role === "admin") return true;
  if (rel.startsWith("private/")) return true;
  if (!rel.startsWith(PUBLIC)) return false;
  return ownerOf(rel) === user.id;
}
