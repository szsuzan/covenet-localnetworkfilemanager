"use client";

import { useEffect, useState } from "react";
import type { Item } from "./types";
import Viewer from "./Viewer";
import { ImageIcon, PlusIcon, TrashIcon } from "./icons";
import { thumbSrc, thumbSrcSet } from "./thumb";

type Album = {
  id: number;
  name: string;
  createdAt: number;
  count: number;
  covers: string[];
};

export default function AlbumsPanel() {
  const [albums, setAlbums] = useState<Album[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [selected, setSelected] = useState<Item | null>(null);

  async function load() {
    try {
      const res = await fetch("/api/albums");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load albums");
      setAlbums(data.albums || []);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load albums");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/albums", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not create album");
      setAlbums(data.albums || []);
      setName("");
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Could not create album");
    } finally {
      setBusy(false);
    }
  }

  async function openAlbum(album: Album) {
    setError("");
    setOpenId(album.id);
    try {
      const res = await fetch(`/api/albums?id=${album.id}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load album");
      setItems(data.items || []);
    } catch (openError) {
      setError(openError instanceof Error ? openError.message : "Could not load album");
    }
  }

  async function removeAlbum(album: Album) {
    if (!window.confirm(`Delete album “${album.name}”? The files are not deleted.`)) return;
    setError("");
    try {
      const res = await fetch("/api/albums", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", id: album.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not delete album");
      setAlbums(data.albums || []);
      if (openId === album.id) setOpenId(null);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Could not delete album");
    }
  }

  async function removeItem(item: Item) {
    if (openId === null) return;
    try {
      const res = await fetch("/api/albums", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remove", id: openId, path: item.path }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not remove item");
      setItems((current) => current.filter((entry) => entry.path !== item.path));
      setAlbums(data.albums || []);
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : "Could not remove item");
    }
  }

  const open = albums.find((album) => album.id === openId) ?? null;

  return (
    <div className="albums-page">
      <div className="page-head">
        <h1>{open ? open.name : "Albums"}</h1>
        {open ? (
          <button className="btn small ghost" onClick={() => setOpenId(null)}>
            Back to albums
          </button>
        ) : (
          <span className="pill">{albums.length} album(s)</span>
        )}
        <span className="grow" />
        {open ? (
          <button className="btn small danger" onClick={() => void removeAlbum(open)}>
            <TrashIcon /> Delete album
          </button>
        ) : null}
      </div>

      {error ? <div className="banner">{error}</div> : null}

      {open ? (
        items.length === 0 ? (
          <div className="empty">
            <ImageIcon width={34} height={34} />
            <strong>This album is empty</strong>
            <span>Select photos or videos in Files and choose Add to album.</span>
          </div>
        ) : (
          <div className="timeline-grid">
            {items.map((item) => (
              <div className="album-item" key={item.path}>
                <button className="timeline-tile" onClick={() => setSelected(item)} title={item.name}>
                  <img
                    src={thumbSrc(item.path, item.mtime, 480)}
                    srcSet={thumbSrcSet(item.path, item.mtime)}
                    sizes="(max-width: 720px) 30vw, 180px"
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                  {item.kind === "video" ? (
                    <span className="timeline-play" aria-hidden="true">
                      ▶
                    </span>
                  ) : null}
                </button>
                <button
                  className="album-remove"
                  title="Remove from album"
                  aria-label="Remove from album"
                  onClick={() => void removeItem(item)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )
      ) : loading ? (
        <div className="muted">Loading albums…</div>
      ) : (
        <>
          <form className="album-create" onSubmit={(event) => void create(event)}>
            <input
              value={name}
              maxLength={80}
              placeholder="New album name"
              onChange={(event) => setName(event.target.value)}
              aria-label="New album name"
            />
            <button className="btn primary" disabled={busy || !name.trim()}>
              <PlusIcon /> Create album
            </button>
          </form>

          {albums.length === 0 ? (
            <div className="empty">
              <ImageIcon width={34} height={34} />
              <strong>No albums yet</strong>
              <span>Create one here, then add photos and videos from Files.</span>
            </div>
          ) : (
            <div className="album-grid">
              {albums.map((album) => (
                <div className="album-wrap" key={album.id}>
                  <button
                    className={`album-card covers-${Math.min(4, album.covers.length)}`}
                    onClick={() => void openAlbum(album)}
                  >
                    <div className="album-cover">
                      {album.covers.length > 0 ? (
                        album.covers.map((cover) => (
                          <img
                            key={cover}
                            src={thumbSrc(cover, 0)}
                            alt=""
                            loading="lazy"
                            onError={(event) => {
                              event.currentTarget.style.display = "none";
                            }}
                          />
                        ))
                      ) : (
                        <ImageIcon width={24} height={24} />
                      )}
                      <span className="album-count">{album.count}</span>
                    </div>
                    <div className="album-body">
                      <div className="album-name">{album.name}</div>
                      <div className="album-meta">
                        {album.count} item{album.count === 1 ? "" : "s"}
                      </div>
                    </div>
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {selected ? (
        <Viewer
          items={items}
          current={selected}
          onClose={() => setSelected(null)}
          onSelect={setSelected}
        />
      ) : null}
    </div>
  );
}
