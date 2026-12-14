"use client";

import { useEffect, useMemo, useState } from "react";
import type { Item } from "./types";
import Viewer from "./Viewer";
import { ImageIcon, KindIcon } from "./icons";
import { thumbSrc, thumbSrcSet } from "./thumb";

type MediaItem = Item & {
  takenAt: number | null;
  camera: string | null;
  width: number | null;
  height: number | null;
};

type TimelineResponse = {
  items: MediaItem[];
  truncated: boolean;
  indexing: boolean;
};

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function stamp(item: MediaItem) {
  return item.takenAt ?? item.mtime;
}

function dayKey(item: MediaItem) {
  const date = new Date(stamp(item));
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function monthKey(item: MediaItem) {
  return dayKey(item).slice(0, 7);
}

function dayLabel(item: MediaItem) {
  return new Date(stamp(item)).toLocaleDateString(undefined, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function TileGrid({ items, onOpen }: { items: MediaItem[]; onOpen: (item: MediaItem) => void }) {
  return (
    <div className="timeline-grid">
      {items.map((item) => (
        <TimelineTile item={item} key={item.path} onOpen={onOpen} />
      ))}
    </div>
  );
}

function TimelineTile({
  item,
  onOpen,
}: {
  item: MediaItem;
  onOpen: (item: MediaItem) => void;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <button
      className="timeline-tile"
      onClick={() => onOpen(item)}
      title={item.name}
    >
      {!failed ? (
        <img
          src={thumbSrc(item.path, item.mtime, 480)}
          srcSet={thumbSrcSet(item.path, item.mtime)}
          sizes="(max-width: 720px) 30vw, 180px"
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="timeline-fallback">
          <KindIcon kind={item.kind} size={24} />
        </span>
      )}
      {item.kind === "video" ? (
        <span className="timeline-play" aria-hidden="true">
          ▶
        </span>
      ) : null}
      {item.takenAt ? (
        <span className="timeline-tile-date">
          {new Date(item.takenAt).toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
          })}
        </span>
      ) : null}
    </button>
  );
}

export default function TimelinePanel({ canUpload = false }: { canUpload?: boolean }) {
  const [data, setData] = useState<TimelineResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<MediaItem | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    fetch(`/api/timeline${refresh ? "?fresh=1" : ""}`)
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || "Could not load the timeline");
        return body as TimelineResponse;
      })
      .then((body) => {
        if (!cancelled) setData(body);
      })
      .catch((loadError) => {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Could not load the timeline");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const items = data?.items ?? [];

  const groups = useMemo(() => {
    const map = new Map<string, MediaItem[]>();
    for (const item of items) {
      const key = dayKey(item);
      const list = map.get(key);
      if (list) list.push(item);
      else map.set(key, [item]);
    }
    return Array.from(map.entries());
  }, [items]);

  const months = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) {
      const key = monthKey(item);
      if (!map.has(key)) {
        const date = new Date(stamp(item));
        map.set(key, `${MONTHS[date.getMonth()]} ${date.getFullYear()}`);
      }
    }
    return Array.from(map.entries());
  }, [items]);

  const onThisDay = useMemo(() => {
    const today = new Date();
    return items.filter((item) => {
      const date = new Date(stamp(item));
      return (
        date.getMonth() === today.getMonth() &&
        date.getDate() === today.getDate() &&
        date.getFullYear() < today.getFullYear()
      );
    });
  }, [items]);

  function jump(month: string) {
    document.getElementById(`tl-${month}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="timeline">
      <div className="page-head">
        <h1>Timeline</h1>
        <span className="pill">{items.length} item(s)</span>
        <span className="grow" />
        <button className="btn small ghost" onClick={() => setRefresh((value) => value + 1)}>
          Refresh
        </button>
      </div>

      {error ? <div className="banner">{error}</div> : null}
      {data?.indexing ? (
        <div className="banner" style={{ borderColor: "var(--border)", background: "var(--panel)", color: "var(--muted)" }}>
          Still reading dates from older photos. Refresh in a moment to include them.
        </div>
      ) : null}
      {data?.truncated ? (
        <div className="muted" style={{ marginBottom: 12, fontSize: 12 }}>
          Showing the first {items.length} photos and videos.
        </div>
      ) : null}

      {loading && !data ? (
        <div className="grid">
          {Array.from({ length: 12 }).map((_, index) => (
            <div className="skeleton" key={index} />
          ))}
        </div>
      ) : items.length === 0 && !error ? (
        <div className="empty">
          <ImageIcon width={34} height={34} />
          <strong>No photos or videos yet</strong>
          <span>Upload some media and it will appear here by capture date.</span>
        </div>
      ) : (
        <>
          {onThisDay.length > 0 ? (
            <section className="timeline-section">
              <div className="section-head">
                <div>
                  <h2>On this day</h2>
                  <p>Photos and videos from previous years</p>
                </div>
              </div>
              <TileGrid items={onThisDay} onOpen={setSelected} />
            </section>
          ) : null}

          <div className="timeline-months" aria-label="Jump to month">
            {months.map(([key, label]) => (
              <button className="timeline-month" key={key} onClick={() => jump(key)}>
                {label}
              </button>
            ))}
          </div>

          {groups.map(([key, group]) => (
            <section className="timeline-section" id={`tl-${key.slice(0, 7)}`} key={key}>
              <div className="timeline-day">{dayLabel(group[0])}</div>
              <TileGrid items={group} onOpen={setSelected} />
            </section>
          ))}
        </>
      )}

      {selected ? (
        <Viewer
          items={items}
          current={selected}
          onClose={() => setSelected(null)}
          onSelect={(item) => setSelected(item as MediaItem)}
          canEditPrivate={canUpload}
        />
      ) : null}
    </div>
  );
}
