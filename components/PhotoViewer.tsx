"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Item } from "./types";
import {
  ChevronLeft,
  ChevronRight,
  CloseIcon,
  DownloadIcon,
  EditIcon,
  InfoIcon,
  PauseIcon,
  PlayIcon,
  RotateIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "./icons";
import { formatBytes } from "./format";
import { thumbSrc } from "./thumb";

type MediaMeta = {
  takenAt: number | null;
  camera: string | null;
  width: number | null;
  height: number | null;
  size: number;
  mtime: number;
};

type EditRecipe = {
  rotate: number;
  straighten: number;
  brightness: number;
  crop: "none" | "square" | "4:3" | "16:9" | "3:2";
};

const NO_EDITS: EditRecipe = { rotate: 0, straighten: 0, brightness: 1, crop: "none" };

function imageUrl(item: Item) {
  if (/\.(heic|heif|tiff?)$/i.test(item.name)) {
    return `/api/preview?path=${encodeURIComponent(item.path)}&v=${item.mtime}`;
  }
  return `/api/stream?path=${encodeURIComponent(item.path)}&v=${item.mtime}`;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export default function PhotoViewer({
  items,
  current,
  onClose,
  onSelect,
  canEditPrivate = false,
}: {
  items: Item[];
  current: Item;
  onClose: () => void;
  onSelect: (item: Item) => void;
  canEditPrivate?: boolean;
}) {
  const canEdit =
    current.path.startsWith("private/")
      ? canEditPrivate
      : current.path.startsWith("public/")
        ? current.canDelete === true
        : false;
  // Photos and videos share the swipe/arrow sequence; slideshow stays image-only.
  const media = items.filter((item) => item.kind === "image" || item.kind === "video");
  const index = media.findIndex((item) => item.path === current.path);
  const previous = index > 0 ? media[index - 1] : null;
  const next = index >= 0 && index < media.length - 1 ? media[index + 1] : null;
  const images = media.filter((item) => item.kind === "image");
  const imageIndex = images.findIndex((item) => item.path === current.path);
  const imageNext =
    imageIndex >= 0 && imageIndex < images.length - 1 ? images[imageIndex + 1] : null;

  const stageRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | null>(null);
  const dragStart = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const touchStart = useRef<{ x: number; y: number; at: number } | null>(null);
  const onSelectRef = useRef(onSelect);
  const nextRef = useRef<Item | null>(imageNext);
  const firstRef = useRef<Item | null>(images[0] || null);
  onSelectRef.current = onSelect;
  nextRef.current = imageNext;
  firstRef.current = images[0] || null;

  const [scale, setScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [slideshow, setSlideshow] = useState(false);
  const [uiVisible, setUiVisible] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [metaOpen, setMetaOpen] = useState(false);
  const [meta, setMeta] = useState<MediaMeta | null>(null);
  const [metaBusy, setMetaBusy] = useState(false);
  const [metaError, setMetaError] = useState("");
  const [editsOpen, setEditsOpen] = useState(false);
  const [recipe, setRecipe] = useState<EditRecipe | null>(null);
  const [draft, setDraft] = useState<EditRecipe>(NO_EDITS);
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState("");
  const [editVersion, setEditVersion] = useState(0);
  const [livePath, setLivePath] = useState("");
  const [liveOpen, setLiveOpen] = useState(false);

  const showUi = useCallback(() => {
    setUiVisible(true);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setUiVisible(false), 3000);
  }, []);

  useEffect(() => {
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
    setMetaOpen(false);
    setMetaError("");
    setEditsOpen(false);
    setEditError("");
    setRecipe(null);
    setDraft(NO_EDITS);
    showUi();
  }, [current.path, showUi]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/edits?path=${encodeURIComponent(current.path)}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (data.edit) {
          setRecipe(data.edit);
          setDraft(data.edit);
        }
      })
      .catch(() => {
        /* edits are optional */
      });
    return () => {
      cancelled = true;
    };
  }, [current.path]);

  useEffect(() => {
    let cancelled = false;
    setLivePath("");
    setLiveOpen(false);
    if (!current.live) return;
    fetch(`/api/live?path=${encodeURIComponent(current.path)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.videoPath) setLivePath(data.videoPath);
      })
      .catch(() => {
        /* Live Photo playback is optional */
      });
    return () => {
      cancelled = true;
    };
  }, [current.path, current.live]);

  useEffect(() => {
    return () => {
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
    };
  }, []);

  // Slideshow: loop through the images, restarting after navigation.
  useEffect(() => {
    if (!slideshow) return;
    const timer = window.setInterval(() => {
      const target = nextRef.current || firstRef.current;
      if (target) onSelectRef.current(target);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [slideshow, current.path]);

  // Preload image neighbours for instant navigation; videos load on demand.
  useEffect(() => {
    for (const item of [previous, next]) {
      if (!item || item.kind !== "image") continue;
      const image = new Image();
      image.src = imageUrl(item);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previous?.path, previous?.mtime, next?.path, next?.mtime]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;

      switch (event.key) {
        case "Escape":
          onClose();
          break;
        case "ArrowLeft":
          event.preventDefault();
          if (previous) onSelect(previous);
          break;
        case "ArrowRight":
          event.preventDefault();
          if (next) onSelect(next);
          break;
        case "+":
        case "=":
          event.preventDefault();
          setScale((value) => clamp(value * 1.2, 1, 5));
          break;
        case "-":
          event.preventDefault();
          setScale((value) => {
            const nextScale = clamp(value / 1.2, 1, 5);
            if (nextScale === 1) setOffset({ x: 0, y: 0 });
            return nextScale;
          });
          break;
        case "0":
          setScale(1);
          setOffset({ x: 0, y: 0 });
          break;
        case "r":
        case "R":
          setRotation((value) => (value + 90) % 360);
          break;
        case " ":
          event.preventDefault();
          setSlideshow((value) => !value);
          break;
        default:
          break;
      }
      showUi();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onSelect, previous, next, showUi]);

  function holdUi() {
    setUiVisible(true);
    if (hideTimer.current) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }

  function zoom(factor: number) {
    setScale((value) => {
      const nextScale = clamp(value * factor, 1, 5);
      if (nextScale === 1) setOffset({ x: 0, y: 0 });
      return nextScale;
    });
    showUi();
  }

  function reset() {
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
    showUi();
  }

  async function toggleMeta() {
    if (metaOpen) {
      setMetaOpen(false);
      return;
    }
    setMetaOpen(true);
    showUi();
    if (meta) return;
    setMetaBusy(true);
    setMetaError("");
    try {
      const res = await fetch(`/api/meta?path=${encodeURIComponent(current.path)}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Could not read metadata");
      setMeta(body as MediaMeta);
    } catch (error) {
      setMetaError(error instanceof Error ? error.message : "Could not read metadata");
    } finally {
      setMetaBusy(false);
    }
  }

  async function saveEdits() {
    setEditBusy(true);
    setEditError("");
    try {
      const res = await fetch("/api/edits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: current.path, ...draft }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Could not save edits");
      setRecipe(body.edit ?? null);
      setDraft(body.edit ?? NO_EDITS);
      setEditVersion(Date.now());
      setEditsOpen(false);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Could not save edits");
    } finally {
      setEditBusy(false);
    }
  }

  async function resetEdits() {
    setEditBusy(true);
    setEditError("");
    try {
      const res = await fetch(`/api/edits?path=${encodeURIComponent(current.path)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Could not reset edits");
      }
      setRecipe(null);
      setDraft(NO_EDITS);
      setEditVersion(Date.now());
      setEditsOpen(false);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : "Could not reset edits");
    } finally {
      setEditBusy(false);
    }
  }

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (scale <= 1) return;
    dragStart.current = {
      x: event.clientX,
      y: event.clientY,
      ox: offset.x,
      oy: offset.y,
    };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!dragStart.current) return;
    const stage = stageRef.current;
    const limitX = stage ? ((scale - 1) * stage.clientWidth) / 2 : 1000;
    const limitY = stage ? ((scale - 1) * stage.clientHeight) / 2 : 1000;
    setOffset({
      x: clamp(dragStart.current.ox + event.clientX - dragStart.current.x, -limitX, limitX),
      y: clamp(dragStart.current.oy + event.clientY - dragStart.current.y, -limitY, limitY),
    });
  }

  function onPointerUp(event: React.PointerEvent<HTMLDivElement>) {
    dragStart.current = null;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
  }

  function onTouchStart(event: React.TouchEvent<HTMLDivElement>) {
    showUi();
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea")) {
      touchStart.current = null;
      return;
    }
    if (scale > 1) {
      touchStart.current = null;
      return;
    }
    const touch = event.touches[0];
    if (!touch) return;
    touchStart.current = { x: touch.clientX, y: touch.clientY, at: Date.now() };
  }

  function onTouchEnd(event: React.TouchEvent<HTMLDivElement>) {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || scale > 1) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Date.now() - start.at > 1500) return;
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    if (dx < 0 && next) onSelect(next);
    else if (dx > 0 && previous) onSelect(previous);
  }

  const displaySrc = recipe
    ? `/api/edit?path=${encodeURIComponent(current.path)}&v=${current.mtime}&e=${editVersion}`
    : imageUrl(current);
  const placeholderSrc = thumbSrc(current.path, current.mtime, 960);

  return (
    <div
      className={`photo-viewer ${uiVisible ? "" : "hide-ui"}`}
      onMouseMove={showUi}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      onWheel={(event) => {
        event.preventDefault();
        zoom(event.deltaY < 0 ? 1.12 : 0.9);
      }}
    >
      <div className="photo-top" onMouseEnter={holdUi} onMouseLeave={showUi}>
        <div className="photo-heading">
          <span className="photo-name">{current.name}</span>
          {index >= 0 ? (
            <span className="photo-counter">
              {index + 1} / {media.length}
            </span>
          ) : null}
        </div>
        <div className="photo-actions">
          {livePath ? (
            <button
              className="photo-icon-btn"
              onClick={() => setLiveOpen(true)}
              title="Play Live Photo"
              aria-label="Play Live Photo"
            >
              <PlayIcon />
            </button>
          ) : null}
          {canEdit ? (
            <button
              className="photo-icon-btn"
              onClick={() => {
                setEditsOpen((value) => !value);
                setDraft(recipe ?? NO_EDITS);
                showUi();
              }}
              title="Adjust photo"
              aria-label="Adjust photo"
            >
              <EditIcon />
            </button>
          ) : null}
          <button
            className="photo-icon-btn"
            onClick={() => void toggleMeta()}
            title="Details"
            aria-label="Details"
          >
            <InfoIcon />
          </button>
          <a
            className="photo-icon-btn"
            href={`/api/stream?path=${encodeURIComponent(current.path)}&download=1`}
            title="Download original"
          >
            <DownloadIcon />
          </a>
          <button className="photo-icon-btn" onClick={onClose} title="Close (Esc)">
            <CloseIcon />
          </button>
        </div>
      </div>

      <div
        className="photo-stage"
        ref={stageRef}
        style={{ cursor: scale > 1 ? (dragging ? "grabbing" : "grab") : "default" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={() => {
          if (scale === 1) {
            setScale(2);
          } else {
            reset();
          }
          showUi();
        }}
      >
        <img
          className="photo-placeholder"
          src={placeholderSrc}
          alt=""
          aria-hidden="true"
          draggable={false}
        />
        <img
          className="photo-img"
          key={current.path}
          src={displaySrc}
          alt={current.name}
          draggable={false}
          decoding="async"
          fetchPriority="high"
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale}) rotate(${rotation}deg)`,
            transition: dragging ? "none" : "transform 0.18s ease",
          }}
        />
      </div>

      {metaOpen ? (
        <div
          className="photo-meta"
          onMouseEnter={holdUi}
          onMouseLeave={showUi}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="photo-meta-head">
            <strong>Details</strong>
            <button
              className="photo-icon-btn"
              onClick={() => setMetaOpen(false)}
              aria-label="Close details"
            >
              <CloseIcon />
            </button>
          </div>
          {metaBusy ? (
            <div className="muted">Loading…</div>
          ) : meta ? (
            <dl className="photo-meta-list">
              <dt>Taken</dt>
              <dd>{meta.takenAt ? new Date(meta.takenAt).toLocaleString() : "Unknown"}</dd>
              <dt>Camera</dt>
              <dd>{meta.camera || "Unknown"}</dd>
              <dt>Dimensions</dt>
              <dd>
                {meta.width && meta.height ? `${meta.width} × ${meta.height}` : "Unknown"}
              </dd>
              <dt>File size</dt>
              <dd>{formatBytes(meta.size)}</dd>
              <dt>Modified</dt>
              <dd>{new Date(meta.mtime).toLocaleString()}</dd>
            </dl>
          ) : (
            <div className="form-error">{metaError}</div>
          )}
        </div>
      ) : null}

      {editsOpen ? (
        <div
          className="photo-meta photo-edit"
          onMouseEnter={holdUi}
          onMouseLeave={showUi}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="photo-meta-head">
            <strong>Adjust</strong>
            <button
              className="photo-icon-btn"
              onClick={() => setEditsOpen(false)}
              aria-label="Close adjustments"
            >
              <CloseIcon />
            </button>
          </div>
          <div className="photo-edit-row">
            <button
              className="btn small"
              onClick={() =>
                setDraft((value) => ({ ...value, rotate: (value.rotate + 270) % 360 }))
              }
            >
              ↺ Left
            </button>
            <button
              className="btn small"
              onClick={() =>
                setDraft((value) => ({ ...value, rotate: (value.rotate + 90) % 360 }))
              }
            >
              ↻ Right
            </button>
          </div>
          <label className="photo-edit-field">
            Straighten
            <input
              type="range"
              min={-15}
              max={15}
              step={1}
              value={draft.straighten}
              onChange={(event) =>
                setDraft((value) => ({ ...value, straighten: Number(event.target.value) }))
              }
            />
          </label>
          <label className="photo-edit-field">
            Brightness
            <input
              type="range"
              min={0.5}
              max={1.5}
              step={0.05}
              value={draft.brightness}
              onChange={(event) =>
                setDraft((value) => ({ ...value, brightness: Number(event.target.value) }))
              }
            />
          </label>
          <label className="photo-edit-field">
            Crop
            <select
              className="sort-select"
              value={draft.crop}
              onChange={(event) =>
                setDraft((value) => ({ ...value, crop: event.target.value as EditRecipe["crop"] }))
              }
            >
              <option value="none">Original ratio</option>
              <option value="square">Square</option>
              <option value="4:3">4:3</option>
              <option value="16:9">16:9</option>
              <option value="3:2">3:2</option>
            </select>
          </label>
          {editError ? <div className="form-error">{editError}</div> : null}
          <div className="photo-edit-row">
            <button
              className="btn small primary"
              disabled={editBusy}
              onClick={() => void saveEdits()}
            >
              {editBusy ? "Saving…" : "Save"}
            </button>
            <button
              className="btn small ghost"
              disabled={editBusy}
              onClick={() => void resetEdits()}
            >
              Reset
            </button>
          </div>
          <p className="photo-edit-note">
            The original file is unchanged; edits apply in this viewer.
          </p>
        </div>
      ) : null}

      {previous ? (
        <button
          className="photo-arrow left"
          onClick={() => onSelect(previous)}
          onMouseEnter={holdUi}
          onMouseLeave={showUi}
          title="Previous"
        >
          <ChevronLeft />
        </button>
      ) : null}
      {next ? (
        <button
          className="photo-arrow right"
          onClick={() => onSelect(next)}
          onMouseEnter={holdUi}
          onMouseLeave={showUi}
          title="Next"
        >
          <ChevronRight />
        </button>
      ) : null}

      <div className="photo-toolbar" onMouseEnter={holdUi} onMouseLeave={showUi}>
        <button className="photo-tool-btn" onClick={() => zoom(0.8)} title="Zoom out">
          <ZoomOutIcon />
        </button>
        <span className="photo-zoom">{Math.round(scale * 100)}%</span>
        <button className="photo-tool-btn" onClick={() => zoom(1.25)} title="Zoom in">
          <ZoomInIcon />
        </button>
        <span className="photo-divider" />
        <button className="photo-tool-btn" onClick={reset} title="Reset zoom">
          <span style={{ fontSize: 11, fontWeight: 700 }}>1:1</span>
        </button>
        <button
          className="photo-tool-btn"
          onClick={() => {
            setRotation((value) => (value + 90) % 360);
            showUi();
          }}
          title="Rotate"
        >
          <RotateIcon />
        </button>
        <span className="photo-divider" />
        <button
          className={`photo-tool-btn ${slideshow ? "active" : ""}`}
          onClick={() => {
            setSlideshow((value) => !value);
            showUi();
          }}
          title={slideshow ? "Pause slideshow" : "Start slideshow"}
        >
          {slideshow ? <PauseIcon /> : <PlayIcon />}
        </button>
      </div>

      {liveOpen && livePath ? (
        <div className="photo-live" onClick={() => setLiveOpen(false)}>
          <video
            src={`/api/stream?path=${encodeURIComponent(livePath)}`}
            autoPlay
            muted
            controls
            playsInline
            onClick={(event) => event.stopPropagation()}
          />
          <button
            className="photo-live-close"
            onClick={() => setLiveOpen(false)}
            aria-label="Close Live Photo"
          >
            <CloseIcon />
          </button>
        </div>
      ) : null}
    </div>
  );
}
