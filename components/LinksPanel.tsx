"use client";

import { useEffect, useState } from "react";
import { formatDate } from "./format";
import { LinkIcon } from "./icons";

type LinkRow = {
  id: number;
  path: string;
  expiresAt: number;
  createdAt: number;
};

function labels(rel: string) {
  const parts = rel.split("/");
  const name = parts[parts.length - 1] || rel;
  const parent = parts.slice(0, -1).join(" / ");
  return { name, parent };
}

export default function LinksPanel() {
  const [links, setLinks] = useState<LinkRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/links");
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not load links");
        if (!cancelled) setLinks(data.links || []);
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Could not load links");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function revoke(link: LinkRow) {
    setBusy(link.id);
    setError("");
    try {
      const res = await fetch("/api/links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke", id: link.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not revoke link");
      setLinks((current) => current.filter((entry) => entry.id !== link.id));
    } catch (revokeError) {
      setError(revokeError instanceof Error ? revokeError.message : "Could not revoke link");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="home">
      <section className="home-section">
        <div className="section-head">
          <div>
            <h2>Active links</h2>
            <p>
              Temporary links you created. The full URL is only shown when a link is made.
            </p>
          </div>
        </div>

        {error ? <div className="banner">{error}</div> : null}

        {loading ? (
          <div className="muted">Loading links…</div>
        ) : links.length === 0 ? (
          <div className="home-empty">
            <span className="home-empty-icon">
              <LinkIcon />
            </span>
            <h2>No active links</h2>
            <p>Use the link button on any file or folder to share it temporarily.</p>
          </div>
        ) : (
          <div className="panel links-panel">
            {links.map((link) => {
              const { name, parent } = labels(link.path);
              return (
                <div className="link-item" key={link.id}>
                  <span className="link-item-icon">
                    <LinkIcon />
                  </span>
                  <div className="link-item-main">
                    <strong title={name}>{name}</strong>
                    <span title={parent}>{parent}</span>
                  </div>
                  <div className="link-item-meta">
                    <span className="muted">Expires {formatDate(link.expiresAt)}</span>
                    <button
                      className="btn small danger"
                      disabled={busy === link.id}
                      onClick={() => void revoke(link)}
                    >
                      {busy === link.id ? "Revoking…" : "Revoke"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
