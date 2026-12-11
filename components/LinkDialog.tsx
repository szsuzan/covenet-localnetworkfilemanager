"use client";

import { useEffect, useState } from "react";
import type { Item } from "./types";
import { formatDate } from "./format";
import { CopyIcon, LinkIcon } from "./icons";

type LinkRow = {
  id: number;
  path: string;
  expiresAt: number;
  createdAt: number;
};

const HOURS = [
  { value: 1, label: "1 hour" },
  { value: 24, label: "24 hours" },
  { value: 168, label: "7 days" },
];

export default function LinkDialog({
  item,
  onClose,
}: {
  item: Item;
  onClose: () => void;
}) {
  const [links, setLinks] = useState<LinkRow[]>([]);
  const [hours, setHours] = useState(24);
  const [created, setCreated] = useState("");
  const [createdId, setCreatedId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [hostNote, setHostNote] = useState("");

  useEffect(() => {
    const host = window.location.hostname.replace(/^\[|\]$/g, "");
    const rawIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
      setHostNote(
        "This address only works on the server. Open CoveNet through its LAN name or Tailscale name before creating a link.",
      );
    } else if (rawIp) {
      setHostNote(
        "This link uses a raw IP address. If the address changes or does not match the certificate, recipients may see a warning and downloads can be blocked. Prefer the CoveNet hostname (host.local) or the Tailscale name.",
      );
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/links?path=${encodeURIComponent(item.path)}`);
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
  }, [item.path]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function create() {
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      const res = await fetch("/api/links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", path: item.path, hours }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not create link");
      setCreated(`${window.location.origin}${data.url}`);
      setCreatedId(Number(data.id) || null);
      setLinks(data.links || []);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Could not create link");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(link: LinkRow) {
    setBusy(true);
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
      if (link.id === createdId) {
        setCreated("");
        setCreatedId(null);
      }
    } catch (revokeError) {
      setError(revokeError instanceof Error ? revokeError.message : "Could not revoke link");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(created);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy automatically. Select the link and copy it.");
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label={`Link ${item.name}`}>
        <div className="modal-head">
          <LinkIcon /> Temporary link
        </div>
        <div className="modal-body">
          <div className="muted" style={{ lineHeight: 1.5 }}>
            Anyone with the link can {item.isDir ? "browse and download" : "view and download"}{" "}
            <strong>{item.name}</strong> until it expires. No sign-in is needed.
          </div>

          {hostNote ? (
            <div style={{ color: "var(--warn)", fontSize: 12, lineHeight: 1.5 }}>
              {hostNote}
            </div>
          ) : null}

          <div className="link-create">
            <select
              className="sort-select"
              value={hours}
              onChange={(event) => setHours(Number(event.target.value))}
              aria-label="Link expiry"
            >
              {HOURS.map((option) => (
                <option value={option.value} key={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <button className="btn primary" onClick={() => void create()} disabled={busy}>
              {busy ? "Creating…" : "Create link"}
            </button>
          </div>

          {created ? (
            <>
              <div className="link-created">
                <input
                  readOnly
                  value={created}
                  onFocus={(event) => event.currentTarget.select()}
                  aria-label="Temporary link"
                />
                <button className="btn small" onClick={() => void copy()}>
                  <CopyIcon /> {copied ? "Copied" : "Copy"}
                </button>
              </div>
              <div className="muted" style={{ fontSize: 11.5 }}>
                Copy it now — the full link is not shown again.
              </div>
            </>
          ) : null}

          {loading ? (
            <div className="muted">Loading links…</div>
          ) : links.length === 0 ? (
            <div className="muted" style={{ fontSize: 12.5 }}>
              No active links for this file.
            </div>
          ) : (
            <div className="link-list">
              {links.map((link) => (
                <div className="link-row" key={link.id}>
                  <span className="muted">Expires {formatDate(link.expiresAt)}</span>
                  <button
                    className="btn small danger"
                    disabled={busy}
                    onClick={() => void revoke(link)}
                  >
                    Revoke
                  </button>
                </div>
              ))}
            </div>
          )}

          {error ? <div className="form-error">{error}</div> : null}
        </div>
        <div className="modal-foot">
          <button className="btn ghost" onClick={onClose} disabled={busy}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
