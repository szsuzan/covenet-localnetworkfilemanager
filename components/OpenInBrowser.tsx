"use client";

import { useState } from "react";

export default function OpenInBrowser() {
  const [tried, setTried] = useState(false);
  const [failed, setFailed] = useState(false);

  async function open() {
    const url = window.location.href;
    setTried(true);
    setFailed(false);

    if (/Android/i.test(navigator.userAgent)) {
      // Android intent: let the system pick the default browser.
      try {
        const scheme = window.location.protocol.replace(":", "") || "https";
        const withoutScheme = url.replace(/^[a-z]+:\/\//i, "");
        window.location.href = `intent://${withoutScheme}#Intent;scheme=${scheme};action=android.intent.action.VIEW;end`;
        return;
      } catch {
        /* fall through to the copy hint */
      }
    }

    if (navigator.share) {
      try {
        await navigator.share({ title: document.title, url });
        return;
      } catch {
        /* user cancelled or the WebView blocked it */
      }
    }

    try {
      await navigator.clipboard.writeText(url);
      setFailed(true);
    } catch {
      window.prompt("Copy this link and open it in Safari or Chrome:", url);
      setFailed(true);
    }
  }

  return (
    <div className="link-open-browser">
      <button className="btn small primary" onClick={() => void open()}>
        Open in browser
      </button>
      {tried && failed ? (
        <span className="muted">
          If nothing opened, copy the link and paste it into Safari or Chrome.
        </span>
      ) : null}
    </div>
  );
}
