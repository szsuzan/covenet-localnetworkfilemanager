"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

const ENDPOINT = "https://sujan-shrestha.info.np/api/visit";
const SESSION_KEY = "cove_visit_session";
const LOGGED_KEY = "cove_visit_paths";

function topLevel(pathname: string): string {
  // /files/abc123/secret.pdf -> /files. Never send file names or IDs.
  const first = pathname.split("/").filter(Boolean)[0];
  return first ? `/${first}` : "/";
}

function referrerOrigin(): string {
  // Origin only: never leak public-link tokens, query strings or fragments.
  try {
    return document.referrer ? new URL(document.referrer).origin : "";
  } catch {
    return "";
  }
}

function deviceInfo() {
  const ua = navigator.userAgent;
  const browser = /Edg|Edge/.test(ua) ? "Edge"
    : /OPR|Opera/.test(ua) ? "Opera"
    : /SamsungBrowser/.test(ua) ? "Samsung Internet"
    : /Firefox|FxiOS/.test(ua) ? "Firefox"
    : /Chrome|CriOS/.test(ua) ? "Chrome"
    : /Safari/.test(ua) ? "Safari"
    : "Unknown";
  const os = /Windows/.test(ua) ? "Windows"
    : /Android/.test(ua) ? "Android"
    : /iPhone|iPad|iPod/.test(ua) ? "iOS"
    : /Mac OS/.test(ua) ? "macOS"
    : /Linux/.test(ua) ? "Linux"
    : "Unknown";
  const device = /iPhone|iPad|iPod/.test(ua) || (/Android/.test(ua) && /Mobile/.test(ua))
    ? "Mobile"
    : /Android/.test(ua) ? "Tablet"
    : "Desktop";
  return { browser, os, device, userAgent: ua };
}

export default function PortfolioTracker() {
  const pathname = usePathname();

  useEffect(() => {
    if (!pathname || pathname.startsWith("/api")) return;
    if (window.location.hostname !== "cove.sujan-shrestha.info.np") return;

    const page = topLevel(pathname);
    try {
      const logged = new Set<string>(JSON.parse(sessionStorage.getItem(LOGGED_KEY) || "[]"));
      if (logged.has(page)) return;
      logged.add(page);
      sessionStorage.setItem(LOGGED_KEY, JSON.stringify(Array.from(logged)));
    } catch {}

    let sessionId = "";
    try {
      sessionId = sessionStorage.getItem(SESSION_KEY) || "";
      if (!sessionId) {
        sessionId = crypto.randomUUID?.() || Math.random().toString(36).slice(2);
        sessionStorage.setItem(SESSION_KEY, sessionId);
      }
    } catch {}

    const info = deviceInfo();
    void fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({
        sessionId,
        pagePath: page,
        referrer: referrerOrigin(),
        ...info,
      }),
    }).catch(() => {});
  }, [pathname]);

  return null;
}
