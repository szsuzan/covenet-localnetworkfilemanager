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
  owner: string;
  owned: boolean;
  canUpload: boolean;
};

type ShareUser = { id: number; username: string };
type ShareRow = { userId: number; canUpload: boolean };

export default function AlbumsPanel() {
  const [albums, setAlbums] = useState<Album[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [selected, setSelected] = useState<Item | null>(null);
  const [shareAlbum, setShareAlbum] = useState<Album | null>(null);
  const [shareUsers, setShareUsers] = useState<ShareUser[]>([]);
  const [shareSelected, setShareSelected] = useState<Set<number>>(new Set());
  const [shareUploads, setShareUploads] = useState<Set<number>>(new Set());
  const [shareBusy, setShareBusy] = useState(false);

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

  async function openShare(album: Album) {
    setShareAlbum(album);
    setError("");
    try {
      const res = await fetch(`/api/albums?share=${album.id}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load album sharing");
      setShareUsers(data.users || []);
      const rows = (data.shares || []) as ShareRow[];
      setShareSelected(new Set(rows.map((row) => row.userId)));
      setShareUploads(new Set(rows.filter((row) => row.canUpload).map((row) => row.userId)));
    } catch (shareError) {
      setError(shareError instanceof Error ? shareError.message : "Could not load sharing");
    }
  }

  async function saveShare() {
    if (!shareAlbum) return;
    setShareBusy(true);
    setError("");
    try {
      const res = await fetch("/api/albums", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "share",
          id: shareAlbum.id,
          members: Array.from(shareSelected).map((userId) => ({
            userId,
            canUpload: shareUploads.has(userId),
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not update sharing");
      setAlbums(data.albums || []);
      setShareAlbum(null);
    } catch (shareError) {
      setError(shareError instanceof Error ? shareError.message : "Could not update sharing");
    } finally {
      setShareBusy(false);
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
        {open?.owned ? (
          <button className="btn small" onClick={() => void openShare(open)}>
            Share album
          </button>
        ) : null}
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
                        {album.owned ? "" : ` · ${album.owner}`}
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

      {shareAlbum ? (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => event.target === event.currentTarget && setShareAlbum(null)}
        >
          <div className="modal" role="dialog" aria-modal="true" aria-label="Share album">
            <div className="modal-head">Share “{shareAlbum.name}”</div>
            <div className="modal-body">
              <div className="share-users">
                {shareUsers.map((entry) => (
                  <div className="share-user-row" key={entry.id}>
                    <label className="share-user">
                      <input
                        type="checkbox"
                        checked={shareSelected.has(entry.id)}
                        onChange={(event) => {
                          setShareSelected((current) => {
                            const next = new Set(current);
                            if (event.target.checked) next.add(entry.id);
                            else next.delete(entry.id);
                            return next;
                          });
                          if (!event.target.checked) {
                            setShareUploads((current) => {
                              const next = new Set(current);
                              next.delete(entry.id);
                              return next;
                            });
                          }
                        }}
                      />
                      <span>{entry.username}</span>
                    </label>
                    {shareSelected.has(entry.id) ? (
                      <label className="check share-upload">
                        <input
                          type="checkbox"
                          checked={shareUploads.has(entry.id)}
                          onChange={(event) => {
                            setShareUploads((current) => {
                              const next = new Set(current);
                              if (event.target.checked) next.add(entry.id);
                              else next.delete(entry.id);
                              return next;
                            });
                          }}
                        />
                        can add
                      </label>
                    ) : null}
                  </div>
                ))}
                {shareUsers.length === 0 ? (
                  <div className="muted" style={{ fontSize: 12 }}>
                    No other active accounts.
                  </div>
                ) : null}
              </div>
              {error ? <div className="form-error">{error}</div> : null}
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setShareAlbum(null)} disabled={shareBusy}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void saveShare()} disabled={shareBusy}>
                {shareBusy ? "Saving…" : "Save sharing"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
