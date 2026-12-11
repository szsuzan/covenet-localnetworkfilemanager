import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { db } from "./db";
import { resolveUserPath } from "./paths";

/** Expiries offered in the UI, in hours. */
export const LINK_HOURS = [1, 24, 168] as const;
const MAX_ACTIVE = 50;

export type LinkUser = { id: number; username: string };

export type LinkRow = {
  id: number;
  path: string;
  expiresAt: number;
  createdAt: number;
};

function tokenHash(token: string) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function shareable(user: LinkUser, virtualPath: string) {
  const { abs, virtual } = resolveUserPath(user, virtualPath);
  if (virtual === "public" || virtual === "private") {
    throw new Error("Choose a file or folder");
  }
  if (virtual === "shared" || virtual.startsWith("shared/")) {
    throw new Error("Cannot create a link for a shared folder");
  }
  const stat = fs.statSync(abs);
  if (!stat.isFile() && !stat.isDirectory()) {
    throw new Error("Only files and folders can have a temporary link");
  }
  return { abs, virtual };
}

export function listLinks(user: LinkUser, virtualPath: string): LinkRow[] {
  const { virtual } = shareable(user, virtualPath);
  return db()
    .prepare(
      `SELECT id, path, expires_at AS expiresAt, created_at AS createdAt
       FROM public_links
       WHERE owner_id = ? AND path = ? AND expires_at > ?
       ORDER BY created_at DESC`,
    )
    .all(user.id, virtual, Date.now()) as LinkRow[];
}

/** Every active link owned by the user, newest first. */
export function listAllLinks(user: LinkUser): LinkRow[] {
  return db()
    .prepare(
      `SELECT id, path, expires_at AS expiresAt, created_at AS createdAt
       FROM public_links
       WHERE owner_id = ? AND expires_at > ?
       ORDER BY created_at DESC`,
    )
    .all(user.id, Date.now()) as LinkRow[];
}

export function createLink(user: LinkUser, virtualPath: string, hours: number) {
  if (!(LINK_HOURS as readonly number[]).includes(hours)) {
    throw new Error("Invalid expiry");
  }
  const { virtual } = shareable(user, virtualPath);
  const database = db();
  database.prepare("DELETE FROM public_links WHERE expires_at <= ?").run(Date.now());
  const active = database
    .prepare("SELECT COUNT(*) AS count FROM public_links WHERE owner_id = ?")
    .get(user.id) as { count: number };
  if (active.count >= MAX_ACTIVE) {
    throw new Error("Too many active links. Revoke one first.");
  }
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  const expiresAt = now + hours * 60 * 60 * 1000;
  const info = database
    .prepare(
      `INSERT INTO public_links (token_hash, owner_id, path, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(tokenHash(token), user.id, virtual, expiresAt, now);
  return {
    id: Number(info.lastInsertRowid),
    token,
    url: `/s/${token}`,
    expiresAt,
  };
}

export function revokeLink(user: LinkUser, id: number) {
  const result = db()
    .prepare("DELETE FROM public_links WHERE id = ? AND owner_id = ?")
    .run(id, user.id);
  if (Number(result.changes) === 0) throw new Error("Link not found");
}

/** Remove links for a Private file after it is renamed, moved or deleted. */
export function revokeLinksUnder(ownerId: number, rel: string) {
  if (!rel) return;
  const base = `private/${rel}`;
  const rows = db()
    .prepare("SELECT id, path FROM public_links WHERE owner_id = ?")
    .all(ownerId) as Array<{ id: number; path: string }>;
  const remove = db().prepare("DELETE FROM public_links WHERE id = ?");
  for (const row of rows) {
    if (row.path === base || row.path.startsWith(`${base}/`)) remove.run(row.id);
  }
}

/** Public paths are shared by everyone; revoke every creator's links on change. */
export function revokePublicLinks(rel: string) {
  if (!rel) return;
  const base = `public/${rel}`;
  const rows = db()
    .prepare("SELECT id, path FROM public_links")
    .all() as Array<{ id: number; path: string }>;
  const remove = db().prepare("DELETE FROM public_links WHERE id = ?");
  for (const row of rows) {
    if (row.path === base || row.path.startsWith(`${base}/`)) remove.run(row.id);
  }
}

export function cleanupUserLinks(userId: number) {
  db().prepare("DELETE FROM public_links WHERE owner_id = ?").run(userId);
}

export function pruneExpiredLinks() {
  const result = db()
    .prepare("DELETE FROM public_links WHERE expires_at <= ?")
    .run(Date.now());
  return Number(result.changes);
}

/** Resolve a public token (and optional path inside a folder link). */
export type LinkTarget = {
  id: number;
  abs: string;
  name: string;
  rootName: string;
  parts: string[];
  isDir: boolean;
  size: number;
  mtime: number;
  expiresAt: number;
};

function cleanSub(sub: string | null | undefined) {
  const cleaned = (sub || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (cleaned.includes("\0")) throw new Error("Not found");
  const parts = cleaned ? cleaned.split("/") : [];
  if (parts.some((part) => part === "." || part === ".." || part === "")) {
    throw new Error("Not found");
  }
  if (parts.some((part) => part.startsWith("."))) {
    throw new Error("Not found");
  }
  return parts;
}

export function resolveLink(
  token: string,
  sub?: string | null,
): LinkTarget {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw new Error("Not found");
  const row = db()
    .prepare(
      `SELECT l.id, l.path, l.expires_at AS expiresAt, u.username AS owner
       FROM public_links l
       JOIN users u ON u.id = l.owner_id
       WHERE l.token_hash = ? AND l.expires_at > ? AND u.disabled = 0`,
    )
    .get(tokenHash(token), Date.now()) as
    | { id: number; path: string; expiresAt: number; owner: string }
    | undefined;
  if (!row) throw new Error("Not found");

  const { abs } = resolveUserPath({ username: row.owner }, row.path);
  const rootStat = fs.statSync(abs);
  if (!rootStat.isFile() && !rootStat.isDirectory()) throw new Error("Not found");
  const parts = cleanSub(sub);
  if (!rootStat.isDirectory() && parts.length > 0) throw new Error("Not found");

  const rootReal = fs.realpathSync(abs);
  const candidate = parts.length ? path.resolve(rootReal, ...parts) : rootReal;
  const targetReal = fs.realpathSync(candidate);
  const relative = path.relative(rootReal, targetReal);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Not found");
  }
  const stat = fs.statSync(targetReal);
  if (!stat.isFile() && !stat.isDirectory()) throw new Error("Not found");

  return {
    id: row.id,
    abs: targetReal,
    name: path.basename(targetReal),
    rootName: path.basename(rootReal),
    parts,
    isDir: stat.isDirectory(),
    size: stat.isFile() ? stat.size : 0,
    mtime: stat.mtimeMs,
    expiresAt: row.expiresAt,
  };
}
