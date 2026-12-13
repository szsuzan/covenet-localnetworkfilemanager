"use client";

import { useEffect, useState } from "react";
import type { Item } from "./types";
import { CloseIcon, PlusIcon } from "./icons";

type Album = {
  id: number;
  name: string;
  count: number;
  owner: string;
  owned: boolean;
  canUpload: boolean;
};

export default function AlbumPicker({
  items,
  onClose,
}: {
  items: Item[];
  onClose: () => void;
}) {
  const [albums, setAlbums] = useState<Album[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/albums")
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled) setAlbums(data.albums || []);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load albums");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function post(body: Record<string, unknown>) {
    const res = await fetch("/api/albums", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Album operation failed");
    return data;
  }

  async function addTo(album: Album) {
    setBusy(true);
    setError("");
    try {
      const data = await post({ action: "add", id: album.id, paths: items.map((item) => item.path) });
      setAlbums(data.albums || albums);
      setNotice(`Added to “${album.name}”`);
      setTimeout(onClose, 600);
    } catch (addError) {
      setError(addError instanceof Error ? addError.message : "Could not add to album");
    } finally {
      setBusy(false);
    }
  }

  async function createAndAdd(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const created = await post({ action: "create", name });
      const id = Number(created.id);
      if (!id) throw new Error("Could not create album");
      const data = await post({ action: "add", id, paths: items.map((item) => item.path) });
      setAlbums(data.albums || []);
      setNotice(`Created “${name.trim()}”`);
      setTimeout(onClose, 600);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Could not create album");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label="Add to album">
        <div className="modal-head">
          Add to album
          <span className="grow" />
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </div>
        <div className="modal-body">
          <div className="muted" style={{ fontSize: 12.5 }}>
            {items.length} item{items.length === 1 ? "" : "s"} selected.
          </div>
          <div className="album-pick-list">
            {albums.map((album) => (
              <button
                className="btn small"
                key={album.id}
                disabled={busy || !album.canUpload}
                title={album.canUpload ? undefined : "Read-only shared album"}
                onClick={() => void addTo(album)}
              >
                {album.name} <span className="muted">({album.count})</span>
                {album.owned ? "" : ` · ${album.owner}`}
              </button>
            ))}
            {albums.length === 0 ? (
              <div className="muted" style={{ fontSize: 12 }}>
                No albums yet — create one below.
              </div>
            ) : null}
          </div>
          <form className="album-create" onSubmit={(event) => void createAndAdd(event)}>
            <input
              value={name}
              maxLength={80}
              placeholder="New album name"
              onChange={(event) => setName(event.target.value)}
              aria-label="New album name"
            />
            <button className="btn primary" disabled={busy || !name.trim()}>
              <PlusIcon /> Create & add
            </button>
          </form>
          {error ? <div className="form-error">{error}</div> : null}
          {notice ? <div className="banner">{notice}</div> : null}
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
