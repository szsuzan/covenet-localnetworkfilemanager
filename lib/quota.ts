import path from "node:path";
import { PRIVATE_ROOT } from "./paths";
import { pathSize } from "./usage";

const GB = 1024 ** 3;

export function quotaFor(user: { quotaBytes?: number }) {
  if (user.quotaBytes && user.quotaBytes > 0) return user.quotaBytes;
  const fallback = Number(process.env.DEFAULT_USER_QUOTA_GB);
  return Number.isFinite(fallback) && fallback > 0 ? Math.round(fallback * GB) : 0;
}

/** Null when the write fits, otherwise a user-facing message. */
export async function quotaError(
  user: { username: string; quotaBytes?: number },
  addingBytes: number,
) {
  const limit = quotaFor(user);
  if (!limit) return null;
  const used = (await pathSize(path.join(PRIVATE_ROOT, user.username))).bytes;
  if (used + Math.max(0, addingBytes) <= limit) return null;
  const gb = (value: number) => (value / GB).toFixed(1);
  return `Storage quota exceeded: ${gb(used)} GB used of ${gb(limit)} GB`;
}
