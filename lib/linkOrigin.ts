import { type NextRequest } from "next/server";

/** Optional stable public host, e.g. https://sz.tailfa92e2.ts.net:3000. */
function configuredOrigin() {
  const raw = (process.env.PUBLIC_LINK_ORIGIN || "").trim().replace(/\/+$/, "");
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    return url.origin;
  } catch {
    return "";
  }
}

/**
 * A configured PUBLIC_LINK_ORIGIN always wins, so links keep working when the
 * laptop changes networks. Without it, use the hostname the browser used.
 */
export function linkOriginForRequest(req: NextRequest) {
  const configured = configuredOrigin();
  if (configured) return configured;
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
  const proto = req.headers.get("x-forwarded-proto") || "https";
  return host ? `${proto}://${host}` : "";
}
