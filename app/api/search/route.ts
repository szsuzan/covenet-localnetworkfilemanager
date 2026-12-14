import { NextResponse, type NextRequest } from "next/server";
import { apiUser, fail } from "@/lib/api";
import { allowRequest } from "@/lib/rateLimit";
import { searchEntries } from "@/lib/searchIndex";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_RESULTS = 200;

export async function GET(req: NextRequest) {
  const user = await apiUser();
  if (!user) return fail("Not signed in", 401);
  if (!allowRequest(`search:${user.id}`, 120, 60_000)) {
    return fail("Too many searches. Try again shortly.", 429);
  }
  const params = new URL(req.url).searchParams;
  const query = (params.get("q") || "").trim().toLowerCase();
  if (query.length < 2) return NextResponse.json({ items: [] });

  const type = params.get("type") || "";
  const sinceDays = Number(params.get("since")) || 0;
  const since = sinceDays > 0 ? Date.now() - sinceDays * 24 * 60 * 60 * 1000 : 0;

  const entries = await searchEntries(user);
  const items = entries
    .filter((entry) => entry.name.toLowerCase().includes(query))
    .filter((entry) => (!type || entry.kind === type) && (!since || entry.mtime >= since))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, MAX_RESULTS);

  return NextResponse.json({ items, truncated: items.length >= MAX_RESULTS });
}
