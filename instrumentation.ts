export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ensureCleanupScheduler } = await import("./lib/cleanup");
  const { ensureMediaIndexScheduler } = await import("./lib/mediaIndex");
  ensureCleanupScheduler();
  ensureMediaIndexScheduler();
}
