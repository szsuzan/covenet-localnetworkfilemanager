import fs from "node:fs";
import path from "node:path";
import { cachedMediaMeta, getMediaMeta } from "./mediaMeta";
import { kindOf } from "./kinds";
import { isHidden, PRIVATE_ROOT, PUBLIC_ROOT, relPath, virtualJoin } from "./paths";

type Node = { dir: string; virtual: string; depth: number };

const globalForIndex = globalThis as unknown as { __coveMediaIndex?: ReturnType<typeof setInterval> };
const queue: Node[] = [];
let started = false;
let running = false;

function seed() {
  queue.length = 0;
  queue.push({ dir: PUBLIC_ROOT, virtual: "public", depth: 0 });
  let users: string[] = [];
  try {
    users = fs
      .readdirSync(PRIVATE_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => entry.name);
  } catch {
    /* no private space yet */
  }
  for (const user of users) {
    queue.push({ dir: path.join(PRIVATE_ROOT, user), virtual: `private/${user}`, depth: 0 });
  }
}

/** Populate media_meta in the background so Timeline does not extract on request. */
async function runBatch() {
  if (running) return;
  running = true;
  const started = Date.now();
  let extracted = 0;
  try {
    if (queue.length === 0) seed();
    while (queue.length && Date.now() - started < 5000 && extracted < 40) {
      const node = queue.shift()!;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(node.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (Date.now() - started >= 5000 || extracted >= 40) {
          queue.unshift(node);
          break;
        }
        if (isHidden(entry.name) || entry.isSymbolicLink()) continue;
        const full = path.join(node.dir, entry.name);
        if (entry.isDirectory()) {
          if (node.depth < 10) {
            queue.push({
              dir: full,
              virtual: virtualJoin(node.virtual, entry.name),
              depth: node.depth + 1,
            });
          }
          continue;
        }
        if (!entry.isFile()) continue;
        const kind = kindOf(entry.name);
        if (kind !== "image" && kind !== "video") continue;
        const rel = relPath(full);
        if (cachedMediaMeta(rel)) continue;
        const stat = await fs.promises.stat(full).catch(() => null);
        if (!stat) continue;
        await getMediaMeta(rel, full, stat).catch(() => null);
        extracted += 1;
      }
    }
  } finally {
    running = false;
  }
}

export function ensureMediaIndexScheduler() {
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (globalForIndex.__coveMediaIndex) return;
  if (!started) {
    started = true;
    setTimeout(() => void runBatch(), 12_000).unref();
  }
  globalForIndex.__coveMediaIndex = setInterval(() => void runBatch(), 5 * 60 * 1000);
  globalForIndex.__coveMediaIndex.unref();
}
