"use client";

import { useEffect, useState } from "react";

const DISMISS_KEY = "cove_continue_inapp";

export default function InAppGate() {
  const [ready, setReady] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [android, setAndroid] = useState(false);
  const [intentHref, setIntentHref] = useState("");
  const [href, setHref] = useState("");
  const [copied, setCopied] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  useEffect(() => {
    try {
      if (sessionStorage.getItem(DISMISS_KEY) === "1") {
        setDismissed(true);
      }
    } catch {
      /* storage is optional */
    }

    const ua = navigator.userAgent;
    const url = window.location.href;
    const scheme = window.location.protocol.replace(":", "") || "https";
    const withoutScheme = url.replace(/^[a-z]+:\/\//i, "");
    setAndroid(/Android/i.test(ua));
    setHref(url);
    setIntentHref(
      `intent://${withoutScheme}#Intent;scheme=${scheme};action=android.intent.action.VIEW;end`,
    );
    setReady(true);
  }, []);

  function stay() {
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* ignore */
    }
    setDismissed(true);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy this link and open it in Safari or Chrome:", window.location.href);
    }
  }

  if (!ready || dismissed) return null;

  return (
    <div className="inapp-gate" role="dialog" aria-modal="true" aria-label="Open in browser">
      <div className="inapp-gate-card">
        <img className="inapp-gate-logo" src="/covenet-icon.png" alt="" />
        <h2>Open this link in your browser</h2>
        <p>
          This link was opened inside another app. In-app browsers often block
          downloads and video playback, so open it in Safari, Chrome or your
          default browser.
        </p>

        <div className="inapp-gate-actions">
          {android ? (
            <a
              className="btn primary"
              href={intentHref}
              onClick={() => setShowHelp(true)}
            >
              Open in default browser
            </a>
          ) : (
            <a
              className="btn primary"
              href={href}
              target="_blank"
              rel="noopener"
              onClick={() => setShowHelp(true)}
            >
              Open in default browser
            </a>
          )}
          <button className="btn" onClick={() => void copy()}>
            {copied ? "Link copied" : "Copy link"}
          </button>
          <button className="btn ghost" onClick={stay}>
            Continue in this app
          </button>
        </div>

        {android ? (
          showHelp ? (
            <p className="inapp-gate-hint">
              If nothing opened, tap the menu in the top corner and choose
              “Open in browser”, or paste the copied link into Chrome.
            </p>
          ) : null
        ) : (
          <p className="inapp-gate-hint">
            {showHelp ? "If no browser opened, tap" : "Tap"} the share or ••• menu,
            then choose <strong>Open in Safari</strong> or{" "}
            <strong>Open in Chrome</strong>. If that is missing, copy the link
            and paste it into your browser.
          </p>
        )}
      </div>
    </div>
  );
}
