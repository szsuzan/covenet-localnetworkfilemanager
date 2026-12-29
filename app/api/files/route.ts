import fs from "node:fs";
import path from "node:path";
import { type NextRequest } from "next/server";
import { apiUser, fail, jsonNoStore, originOk, safeError } from "@/lib/api";
import type { SessionUser } from "@/lib/db";
import { kindOf } from "@/lib/kinds";
import {
  assertName,
  isHidden,
  PRIVATE_ROOT,
  PUBLIC_ROOT,
  relPath,
  resolveUserPath,
  uniqueDestination,
  virtualJoin,
  virtualParent,
} from "@/lib/paths";
import { receivedShareItems, revokeSharesUnder } from "@/lib/shares";
import { revokeLinksUnder, revokePublicLinks } from "@/lib/links";
import { moveToTrash } from "@/lib/trash";
import { audit } from "@/lib/audit";
import {
  canDeletePath,
  forgetOwner,
  moveOwner,
  ownerFromMap,
  ownershipMap,
  recordOwner,
} from "@/lib/owners";
import { quotaError } from "@/lib/quota";
import { pathSize } from "@/lib/usage";
import { invalidateSearchIndex } from "@/lib/searchIndex";
import { forgetMediaMeta, moveMediaMeta } from "@/lib/mediaMeta";
import { forgetHashes, moveHashes, recordHash } from "@/lib/hashes";
import { forgetEdits, moveEdits } from "@/lib/edits";
import { hasLiveVideo, liveImageFor } from "@/lib/live";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Item = {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mtime: number;
  kind: string;
  canDelete?: boolean;
  live?: boolean;
};

async function rootListing(user: SessionUser) {
  const [pub, priv, shared] = await Promise.all([
    fs.promises.stat(PUBLIC_ROOT).catch(() => null),
    fs.promises.stat(path.join(PRIVATE_ROOT, user.username)).catch(() => null),
    receivedShareItems(user),
  ]);
  const items: Item[] = [
    {
      name: "Public",
      path: "public",
      isDir: true,
      size: 0,
      mtime: pub ? Math.floor(pub.mtimeMs) : 0,
      kind: "folder",
    },
    {
      name: "Private",
      path: "private",
      isDir: true,
      size: 0,
      mtime: priv ? Math.floor(priv.mtimeMs) : 0,
      kind: "folder",
    },
  ];
  if (shared.length > 0) {
    items.push({
      name: "Shared with me",
      path: "shared",
      isDir: true,
      size: 0,
      mtime: Math.max(...shared.map((item) => item.mtime)),
      kind: "folder",
    });
  }
  return { path: "", parent: "", items };
}

async function list(user: SessionUser, rel: string) {
  if (!rel) return rootListing(user);
  if (rel === "shared") {
    return { path: "shared", parent: "", items: await receivedShareItems(user) };
  }
  if (rel.startsWith("shared/") && rel.split("/").length === 2) {
    const owner = rel.slice("shared/".length);
    const items = (await receivedShareItems(user)).filter((item) =>
      item.path.startsWith(`shared/${owner}/`),
    );
    return { path: rel, parent: "shared", items };
  }

  const { abs: dir, virtual } = resolveUserPath(user, rel);
  const stat = await fs.promises.stat(dir);
  if (!stat.isDirectory()) throw new Error("Not a folder");

  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  const items: Item[] = [];
  const visible = entries
    .filter((entry) => !isHidden(entry.name) && !entry.isSymbolicLink())
    .slice(0, 5000)
    .filter((entry) => {
      if (!entry.isFile() || !/\.(mov|mp4)$/i.test(entry.name)) return true;
      // The MOV of a Live Photo is played from the HEIC badge, not listed twice.
      return !liveImageFor(path.join(dir, entry.name));
    });

  // Stat in small batches: 5000 sequential stats is slow on large folders.
  for (let offset = 0; offset < visible.length; offset += 32) {
    const batch = await Promise.all(
      visible.slice(offset, offset + 32).map(async (entry) => {
        const full = path.join(dir, entry.name);
        try {
          const st = await fs.promises.stat(full);
          const isDir = st.isDirectory();
          const kind = kindOf(entry.name, isDir);
          return {
            name: entry.name,
            path: virtualJoin(virtual, entry.name),
            isDir,
            size: isDir ? 0 : st.size,
            mtime: Math.floor(st.mtimeMs),
            kind,
            live: !isDir && kind === "image" && /\.(heic|heif)$/i.test(entry.name)
              ? hasLiveVideo(full)
              : false,
          } satisfies Item;
        } catch {
          return null;
        }
      }),
    );
    for (const item of batch) if (item) items.push(item);
  }
  items.sort((a, b) =>
    a.isDir === b.isDir
      ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
      : a.isDir
        ? -1
        : 1,
  );

  const owners = virtual.startsWith("public") ? ownershipMap() : null;
  for (const item of items) {
    item.canDelete = virtual.startsWith("shared")
      ? false
      : virtual.startsWith("public")
        ? user.role === "admin" ||
          (owners ? ownerFromMap(owners, item.path) === user.id : false)
        : true;
  }

  return { path: virtual, parent: virtualParent(virtual), items };
}

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  const url = new URL(req.url);
  const rel = url.searchParams.get("path") || "";
  const limit = Number(url.searchParams.get("limit"));
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
  try {
    const data = await list(user, rel);
    if (Number.isFinite(limit) && limit > 0) {
      return jsonNoStore({
        ...data,
        items: data.items.slice(offset, offset + Math.min(1000, Math.floor(limit))),
        total: data.items.length,
        offset,
      });
    }
    return jsonNoStore(data);
  } catch (error) {
    return fail(safeError(error, "Could not read folder"), 404);
  }
}

export async function POST(req: NextRequest) {
  if (!originOk(req)) return fail("Bad origin", 403);
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  if (!user.canUpload) return fail("Your account is read-only", 403);
  invalidateSearchIndex();

  const body = (await req.json().catch(() => null)) as
    | { action?: string; path?: string; dir?: string; name?: string; destDir?: string }
    | null;
  if (!body?.action) return fail("Missing action");

  const readOnly = (virtual: string) =>
    virtual === "shared" || virtual.startsWith("shared/");
  const revokePrivateRefs = (virtual: string) => {
    if (!virtual.startsWith("private/")) return;
    const rel = virtual.slice("private/".length);
    if (rel) {
      revokeSharesUnder(user.id, rel);
      revokeLinksUnder(user.id, rel);
    }
  };
  const revokePublicRefs = (virtual: string) => {
    if (!virtual.startsWith("public/")) return;
    const rel = virtual.slice("public/".length);
    if (rel) revokePublicLinks(rel);
  };

  try {
    if (body.action === "mkdir") {
      if (!body.dir) return fail("Open Public or Private first");
      const name = assertName(body.name || "");
      const target = virtualJoin(body.dir, name);
      if (readOnly(target)) return fail("Shared folders are read-only", 403);
      const { abs } = resolveUserPath(user, target);
      await fs.promises.mkdir(abs);
      recordOwner(target, user.id);
      audit(user, "folder.create", target, req);
      return jsonNoStore({ ok: true, path: target });
    }

    if (body.action === "rename") {
      const { abs: src, virtual } = resolveUserPath(user, body.path);
      if (readOnly(virtual)) return fail("Shared folders are read-only", 403);
      if (virtual === "public" || virtual === "private") {
        return fail("Cannot rename a space");
      }
      if (!canDeletePath(user, virtual)) {
        return fail("Only the owner or an admin can rename this", 403);
      }
      const name = assertName(body.name || "");
      const dest = path.join(path.dirname(src), name);
      if (fs.existsSync(dest)) {
        return fail("A file or folder with that name already exists", 409);
      }
      await fs.promises.rename(src, dest);
      const next = virtualJoin(virtualParent(virtual), name);
      moveOwner(virtual, next, user.id);
      moveMediaMeta(relPath(src), relPath(dest));
      moveHashes(relPath(src), relPath(dest));
      moveEdits(relPath(src), relPath(dest));
      revokePrivateRefs(virtual);
      revokePublicRefs(virtual);
      audit(user, "file.rename", `${virtual} -> ${name}`, req);
      return jsonNoStore({
        ok: true,
        path: next,
      });
    }

    if (body.action === "move") {
      const { abs: src, virtual } = resolveUserPath(user, body.path);
      if (readOnly(virtual)) return fail("Shared folders are read-only", 403);
      if (virtual === "public" || virtual === "private") {
        return fail("Cannot move a space");
      }
      if (!canDeletePath(user, virtual)) {
        return fail("Only the owner or an admin can move this", 403);
      }
      const { abs: destDir, virtual: destVirtual } = resolveUserPath(
        user,
        body.destDir,
      );
      if (readOnly(destVirtual)) return fail("Shared folders are read-only", 403);
      const dirStat = await fs.promises.stat(destDir);
      if (!dirStat.isDirectory()) return fail("Destination is not a folder");
      if (path.dirname(src) === destDir) {
        return fail("Item is already in this folder", 409);
      }
      if (destDir === src || destDir.startsWith(src + path.sep)) {
        return fail("Cannot move a folder inside itself");
      }
      const dest = uniqueDestination(destDir, path.basename(src));
      await fs.promises.rename(src, dest);
      const movedPath = virtualJoin(destVirtual, path.basename(dest));
      moveOwner(virtual, movedPath, user.id);
      moveMediaMeta(relPath(src), relPath(dest));
      moveHashes(relPath(src), relPath(dest));
      moveEdits(relPath(src), relPath(dest));
      revokePrivateRefs(virtual);
      revokePublicRefs(virtual);
      audit(user, "file.move", `${virtual} -> ${destVirtual}`, req);
      return jsonNoStore({
        ok: true,
        path: movedPath,
      });
    }

    if (body.action === "copy") {
      const { abs: src, virtual } = resolveUserPath(user, body.path);
      if (virtual === "public" || virtual === "private") {
        return fail("Cannot copy a space");
      }
      if (readOnly(virtual)) return fail("Shared folders are read-only", 403);
      const { abs: destDir, virtual: destVirtual } = resolveUserPath(
        user,
        body.destDir,
      );
      if (readOnly(destVirtual)) return fail("Shared folders are read-only", 403);
      const dirStat = await fs.promises.stat(destDir);
      if (!dirStat.isDirectory()) return fail("Destination is not a folder");
      if (destDir === src || destDir.startsWith(src + path.sep)) {
        return fail("Cannot copy a folder inside itself");
      }
      const [srcReal, destReal] = await Promise.all([
        fs.promises.realpath(src),
        fs.promises.realpath(destDir),
      ]);
      if (destReal === srcReal || destReal.startsWith(srcReal + path.sep)) {
        return fail("Cannot copy a folder inside itself");
      }
      if (destVirtual.startsWith("private/")) {
        const sourceSize = await pathSize(src);
        const overQuota = await quotaError(user, sourceSize.bytes);
        if (overQuota) return fail(overQuota, 413);
      }
      const dest = uniqueDestination(destDir, path.basename(src));
      await fs.promises.cp(src, dest, { recursive: true, force: false, errorOnExist: true });
      const copiedPath = virtualJoin(destVirtual, path.basename(dest));
      recordOwner(copiedPath, user.id);
      const copiedStat = await fs.promises.stat(dest);
      void recordHash(relPath(dest), dest, copiedStat).catch(() => {});
      audit(user, "file.copy", `${virtual} -> ${destVirtual}`, req);
      return jsonNoStore({
        ok: true,
        path: copiedPath,
      });
    }

    if (body.action === "delete") {
      const { abs: src, virtual } = resolveUserPath(user, body.path);
      if (readOnly(virtual)) return fail("Shared folders are read-only", 403);
      if (virtual === "public" || virtual === "private") {
        return fail("Cannot delete a space");
      }
      if (!canDeletePath(user, virtual)) {
        return fail("Only the owner or an admin can delete this", 403);
      }
      const creatorId = virtual.startsWith("public")
        ? ownerFromMap(ownershipMap(), virtual)
        : user.id;
      await fs.promises.lstat(src);
      await moveToTrash(src, virtual, user.id, creatorId);
      forgetOwner(virtual);
      forgetMediaMeta(relPath(src));
      forgetHashes(relPath(src));
      forgetEdits(relPath(src));
      revokePrivateRefs(virtual);
      revokePublicRefs(virtual);
      audit(user, "file.delete", virtual, req);
      return jsonNoStore({ ok: true });
    }

    return fail("Unknown action");
  } catch (error) {
    const message = safeError(error, "Operation failed");
    return fail(message, message.includes("exist") ? 409 : 400);
  }
}
