export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ensureCleanupScheduler } = await import("./lib/cleanup");
  ensureCleanupScheduler();
}
