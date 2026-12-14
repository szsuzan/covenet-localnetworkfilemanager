"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Item, SessionUser } from "./types";
import Viewer from "./Viewer";
import { PromptDialog } from "./Dialogs";
import ConfirmDialog from "./ConfirmDialog";
import ShareDialog from "./ShareDialog";
import LinkDialog from "./LinkDialog";
import ThemeToggle from "./ThemeToggle";
import Avatar from "./Avatar";
import AlbumPicker from "./AlbumPicker";
import { thumbSrc, thumbSrcSet } from "./thumb";
import PublicHome from "./PublicHome";
import {
  CameraIcon,
  CloseIcon,
  ClockIcon,
  CopyIcon,
  DownloadIcon,
  EditIcon,
  FolderIcon,
  FolderUpIcon,
  GridIcon,
  HomeIcon,
  ImageIcon,
  KindIcon,
  LinkIcon,
  ListIcon,
  LockIcon,
  LogoutIcon,
  MenuIcon,
  PlusIcon,
  ScissorsIcon,
  SearchIcon,
  StarFilledIcon,
  StarIcon,
  TrashIcon,
  UploadIcon,
  UserIcon,
  UsersIcon,
  KeyIcon,
} from "./icons";
import { formatBytes, formatDate } from "./format";

// Bigger chunks cut per-request overhead on phones; the API caps a chunk at 32 MiB.
const CHUNK = 24 * 1024 * 1024;
const PAGE_SIZE = 200;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type ChunkResult = { status: number; data: Record<string, unknown> };

/** XHR instead of fetch so the progress bar moves inside a large chunk. */
function putChunk(
  url: string,
  blob: Blob,
  signal: AbortSignal,
  onProgress: (loaded: number) => void,
): Promise<ChunkResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      callback();
    };
    const onAbort = () => xhr.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded);
    };
    xhr.onload = () => {
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        data = {};
      }
      finish(() => resolve({ status: xhr.status, data }));
    };
    xhr.onerror = () => finish(() => reject(new TypeError("Network error")));
    xhr.onabort = () => finish(() => reject(new DOMException("Aborted", "AbortError")));
    xhr.send(blob);
  });
}

type Mode = "files" | "recent" | "favorites";

type Task = {
  id: string;
  file: File;
  name: string;
  size: number;
  loaded: number;
  dir: string;
  status: "uploading" | "paused" | "done" | "error";
  error?: string;
  autoResume?: boolean;
  autoRetries?: number;
};

type DialogState = { mode: "mkdir" } | { mode: "rename"; item: Item } | null;

type Dropped = { file: File; dir: string };

function fnv(seed: number, input: string) {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Deterministic id, so re-selecting the same file after a reload resumes from the server part. */
function uploadIdFor(dir: string, file: File, userId: number) {
  const source = `${userId}|${dir}|${file.name}|${file.size}|${file.lastModified}`;
  return [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b]
    .map((seed) => fnv(seed, source))
    .join("");
}

async function collectEntry(entry: FileSystemEntry, dir: string, out: Dropped[]) {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject),
    );
    out.push({ file, dir });
    return;
  }
  if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const folderDir = dir ? `${dir}/${entry.name}` : entry.name;
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
        reader.readEntries(resolve, reject),
      );
      if (batch.length === 0) break;
      for (const child of batch) await collectEntry(child, folderDir, out);
    }
  }
}

async function collectDropped(data: DataTransfer, baseDir: string) {
  const out: Dropped[] = [];
  const entries: FileSystemEntry[] = [];
  for (const item of Array.from(data.items)) {
    const entry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }
    ).webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }
  if (entries.length === 0) {
    for (const file of Array.from(data.files)) out.push({ file, dir: baseDir });
    return out;
  }
  for (const entry of entries) await collectEntry(entry, baseDir, out);
  return out;
}

// Keep this at module scope: declaring it inside the page remounts the image on
// every state change and makes the whole grid flash after each action.
function Thumb({ item }: { item: Item }) {
  const [failed, setFailed] = useState(false);
  const preview =
    (item.kind === "image" ||
      item.kind === "video" ||
      item.kind === "pdf" ||
      item.kind === "folder") &&
    !failed;
  return (
    <div className={`thumb ${item.kind}`}>
      {preview ? (
        <img
          loading="lazy"
          decoding="async"
          alt=""
          src={thumbSrc(item.path, item.mtime)}
          srcSet={thumbSrcSet(item.path, item.mtime)}
          sizes="(max-width: 720px) 45vw, 220px"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="kind-icon">
          <KindIcon kind={item.kind} size={24} />
        </div>
      )}
      {item.live ? (
        <span className="badge">LIVE</span>
      ) : item.kind === "video" ? (
        <span className="badge">
          {item.position && item.duration ? `${Math.round((item.position / item.duration) * 100)}%` : "VIDEO"}
        </span>
      ) : item.kind === "pdf" ? (
        <span className="badge">PDF</span>
      ) : null}
    </div>
  );
}

export default function FileBrowser({
  user,
  initialPath = "",
  initialView,
  initialQuery = "",
}: {
  user: SessionUser;
  initialPath?: string;
  initialView?: string;
  initialQuery?: string;
}) {
  const router = useRouter();
  const [path, setPath] = useState(initialPath);
  const [mode, setMode] = useState<Mode>(
    initialView === "recent" ? "recent" : initialView === "favorites" ? "favorites" : "files",
  );
  const [items, setItems] = useState<Item[]>([]);
  const [special, setSpecial] = useState<Item[]>([]);
  const [specialLoading, setSpecialLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [sort, setSort] = useState<"name" | "date" | "size">("name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [query, setQuery] = useState(initialQuery);
  const [searchResults, setSearchResults] = useState<Item[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [searchType, setSearchType] = useState("");
  const [searchSince, setSearchSince] = useState(0);
  const [searchRefresh, setSearchRefresh] = useState(0);
  const [viewer, setViewer] = useState<Item | null>(null);
  const [albumOpen, setAlbumOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<Item | null>(null);
  const [linkTarget, setLinkTarget] = useState<Item | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [clipboard, setClipboard] = useState<{
    items: Item[];
    op: "move" | "copy";
  } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [clipboardBusy, setClipboardBusy] = useState(false);
  const [favoritePaths, setFavoritePaths] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<DialogState>(null);
  const [dialogError, setDialogError] = useState("");
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dragOverPath, setDragOverPath] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const moreRef = useRef<HTMLDivElement>(null);
  const [toasts, setToasts] = useState<Array<{ id: number; text: string }>>([]);
  const [homeRefresh, setHomeRefresh] = useState(0);
  const [confirm, setConfirm] = useState<{
    title: string;
    message: string;
    action: () => Promise<void> | void;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const toastSeq = useRef(0);
  const menuRef = useRef<HTMLDivElement>(null);
  const dragDepth = useRef(0);
  const abortRefs = useRef(new Map<string, AbortController>());
  const skipUploads = useRef(new Set<string>());
  const pathRef = useRef(path);
  pathRef.current = path;
  const loadSeq = useRef(0);
  const tasksRef = useRef<Task[]>([]);
  tasksRef.current = tasks;
  const wakeLock = useRef<WakeLockSentinel | null>(null);
  const resumeUpload = useRef<(task: Task) => Promise<void>>(async () => {});

  useEffect(() => {
    if (!drawerOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    drawerCloseRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDrawerOpen(false);
        return;
      }
      if (event.key !== "Tab" || !drawerRef.current) return;
      const nodes = Array.from(
        drawerRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
        ),
      );
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
      menuBtnRef.current?.focus();
    };
  }, [drawerOpen]);

  async function load(target: string, quiet = false) {
    const seq = ++loadSeq.current;
    if (!quiet) setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/files?path=${encodeURIComponent(target)}`);
      const data = await res.json().catch(() => ({}));
      if (seq !== loadSeq.current) return;
      if (!res.ok) {
        setError(data.error || "Could not open this folder");
        if (!quiet) setItems([]);
        return;
      }
      setItems(data.items || []);
      setSelected(new Set());
    } catch {
      if (seq !== loadSeq.current) return;
      setError("Could not reach the server");
      if (!quiet) setItems([]);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }

  async function loadFavorites() {
    try {
      const res = await fetch("/api/favorites");
      const data = await res.json().catch(() => ({}));
      if (res.ok) setFavoritePaths(new Set<string>(data.paths || []));
    } catch {
      /* ignore */
    }
  }

  async function refreshCurrent() {
    if (mode === "files") {
      await load(pathRef.current, true);
      if (searchResults) setSearchRefresh((value) => value + 1);
      if (pathRef.current === "") setHomeRefresh((value) => value + 1);
    } else {
      setRefreshKey((value) => value + 1);
    }
  }

  useEffect(() => {
    void loadFavorites();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (mode !== "files") return;
    void load(path);
    setVisibleCount(PAGE_SIZE);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, mode]);

  useEffect(() => {
    if (mode === "files") {
      setSpecial([]);
      return;
    }
    let cancelled = false;
    setSpecialLoading(true);
    (async () => {
      try {
        const res = await fetch(`/api/${mode}`);
        const data = await res.json().catch(() => ({}));
        if (!cancelled) setSpecial(data.items || []);
      } catch {
        if (!cancelled) setSpecial([]);
      } finally {
        if (!cancelled) setSpecialLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, refreshKey]);

  useEffect(() => {
    const q = query.trim();
    setSelected(new Set());
    if (q.length < 2) {
      setSearchResults(null);
      setSearchTruncated(false);
      setSearching(false);
      return;
    }
    setSearching(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q });
        if (searchType) params.set("type", searchType);
        if (searchSince) params.set("since", String(searchSince));
        const res = await fetch(`/api/search?${params.toString()}`, {
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setSearchResults([]);
          setSearchTruncated(false);
          setError(data.error || "Search failed");
          return;
        }
        setSearchResults(data.items || []);
        setSearchTruncated(Boolean(data.truncated));
      } catch {
        if (!controller.signal.aborted) {
          setSearchResults([]);
          setSearchTruncated(false);
          setError("Could not reach the server");
        }
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, searchRefresh, searchType, searchSince]);

  // Keep ?q= in the URL so browser Back/Forward move between search and folder.
  useEffect(() => {
    if (mode !== "files") return;
    const q = query.trim();
    const url = new URL(window.location.href);
    const current = url.searchParams.get("q") || "";
    if (q.length >= 2) {
      if (current === q) return;
      url.searchParams.set("q", q);
      if (current) {
        window.history.replaceState(window.history.state, "", url);
      } else {
        window.history.pushState(window.history.state, "", url);
      }
    } else if (current) {
      url.searchParams.delete("q");
      window.history.pushState(window.history.state, "", url);
    }
  }, [query, mode]);

  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [menuOpen]);

  useEffect(() => {
    const onPop = () => {
      const params = new URLSearchParams(window.location.search);
      const nextPath = params.get("path") || "";
      const view = params.get("view");
      const nextMode: Mode =
        view === "recent" ? "recent" : view === "favorites" ? "favorites" : "files";
      setMode(nextMode);
      setPath(nextPath);
      setQuery(params.get("q") || "");
      setSearchResults(null);
      const state = window.history.state as { file?: Item } | null;
      setViewer(state?.file ?? null);
      setSelected(new Set());
      setVisibleCount(PAGE_SIZE);
      setError("");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const sorted = [...items].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    const direction = sortDir === "asc" ? 1 : -1;
    if (sort === "date") return (a.mtime - b.mtime) * direction;
    if (sort === "size") return (a.size - b.size) * direction;
    return (
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) *
      direction
    );
  });

  const displayed = searchResults ?? (mode === "files" ? sorted : special);
  const visible = displayed.slice(0, visibleCount);

  useEffect(() => {
    if (displayed.length <= visibleCount) return;
    const target = moreRef.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        setVisibleCount((value) => value + PAGE_SIZE);
      },
      { rootMargin: "500px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [displayed.length, visibleCount]);
  const selectedItems = displayed.filter((item) => selected.has(item.path));
  const canDeleteSelection = selectedItems.every((item) => item.canDelete !== false);

  useEffect(() => {
    setSelected((current) => {
      const paths = new Set(displayed.map((item) => item.path));
      const next = new Set([...current].filter((itemPath) => paths.has(itemPath)));
      return next.size === current.size ? current : next;
    });
  }, [displayed]);
  const crumbParts = path ? path.split("/") : [];
  const atRoot = path === "";
  const homeView = mode === "files" && atRoot && !searchResults;
  const inPublic = path === "public" || path.startsWith("public/");
  const inPrivate = path === "private" || path.startsWith("private/");
  const inShared = path === "shared" || path.startsWith("shared/");
  const cutPaths = new Set(
    clipboard?.op === "move" ? clipboard.items.map((item) => item.path) : [],
  );

  function updateUrl(nextMode: Mode, target: string) {
    const url =
      nextMode === "files"
        ? target
          ? `/files?path=${encodeURIComponent(target)}`
          : "/files"
        : `/files?view=${nextMode}`;
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== url) window.history.pushState(null, "", url);
  }

  function navigate(target: string) {
    setMode("files");
    setPath(target);
    setQuery("");
    setSearchResults(null);
    setViewer(null);
    setSelected(new Set());
    setVisibleCount(PAGE_SIZE);
    updateUrl("files", target);
    window.scrollTo({ top: 0 });
  }

  function switchMode(next: Mode) {
    setMode(next);
    setQuery("");
    setSearchResults(null);
    setViewer(null);
    setSelected(new Set());
    setVisibleCount(PAGE_SIZE);
    updateUrl(next, pathRef.current);
    window.scrollTo({ top: 0 });
  }

  function openItem(item: Item) {
    if (item.isDir) navigate(item.path);
    else openViewer(item);
  }

  function openViewer(item: Item) {
    setViewer(item);
    try {
      window.history.pushState(
        { ...(window.history.state || {}), file: item },
        "",
        window.location.href,
      );
    } catch {
      /* history is best-effort */
    }
  }

  function selectViewer(item: Item) {
    setViewer(item);
    try {
      window.history.replaceState(
        { ...(window.history.state || {}), file: item },
        "",
        window.location.href,
      );
    } catch {
      /* history is best-effort */
    }
  }

  function closeViewer() {
    const state = window.history.state as { file?: Item } | null;
    if (state?.file) {
      window.history.back();
      return;
    }
    setViewer(null);
  }

  async function mutate(body: Record<string, unknown>) {
    const res = await fetch("/api/files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Operation failed");
    return data;
  }

  async function operation(body: Record<string, unknown>) {
    await mutate(body);
    await refreshCurrent();
  }

  function patchTask(id: string, partial: Partial<Task>) {
    setTasks((current) =>
      current.map((task) => (task.id === id ? { ...task, ...partial } : task)),
    );
  }

  function toast(text: string) {
    const id = ++toastSeq.current;
    setToasts((current) => [...current, { id, text }]);
    setTimeout(() => {
      setToasts((current) => current.filter((entry) => entry.id !== id));
    }, 4000);
  }

  async function uploadOne(task: Task) {
    if (skipUploads.current.has(task.id)) return;
    const controller = new AbortController();
    abortRefs.current.set(task.id, controller);
    patchTask(task.id, { status: "uploading", error: undefined, autoResume: false });

    try {
      const init = await fetch("/api/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "init",
          id: task.id,
          dir: task.dir,
          name: task.name,
          size: task.size,
        }),
        signal: controller.signal,
      });
      const initData = await init.json().catch(() => ({}));
      if (!init.ok) throw new Error(initData.error || "Could not start upload");

      let offset = Number(initData.offset || 0);
      patchTask(task.id, { loaded: offset });

      while (offset < task.size) {
        if (controller.signal.aborted) throw new DOMException("paused", "AbortError");
        const blob = task.file.slice(offset, offset + CHUNK);
        let result: ChunkResult | null = null;
        // Retry a chunk that failed on a flaky mobile link before giving up.
        for (let attempt = 0; ; attempt += 1) {
          try {
            result = await putChunk(
              `/api/upload?id=${encodeURIComponent(task.id)}&offset=${offset}`,
              blob,
              controller.signal,
              (loaded) => {
                patchTask(task.id, {
                  loaded: Math.min(task.size, offset + loaded),
                });
              },
            );
          } catch (chunkError) {
            if (controller.signal.aborted) throw chunkError;
            if (attempt >= 3) throw chunkError;
            await pause(1500 * (attempt + 1));
            continue;
          }
          if (result.status === 409 || (result.status >= 200 && result.status < 300)) {
            break;
          }
          if (result.status >= 500 && attempt < 3) {
            await pause(1500 * (attempt + 1));
            continue;
          }
          throw new Error(String(result.data.error || "Upload failed"));
        }
        if (!result) throw new Error("Upload failed");
        if (result.status === 409 && typeof result.data.offset === "number") {
          offset = Number(result.data.offset);
          patchTask(task.id, { loaded: offset });
          continue;
        }
        offset = Number(result.data.offset);
        patchTask(task.id, { loaded: offset });
      }

      const done = await fetch("/api/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "complete", id: task.id }),
        signal: controller.signal,
      });
      const doneData = await done.json().catch(() => ({}));
      if (!done.ok) throw new Error(doneData.error || "Could not finish upload");
      patchTask(task.id, { status: "done", loaded: task.size });
      await refreshCurrent();
    } catch (uploadError) {
      if (abortRefs.current.get(task.id) !== controller) return;
      if (controller.signal.aborted) {
        patchTask(task.id, { status: "paused", autoResume: false });
      } else {
        const message =
          uploadError instanceof Error ? uploadError.message : "Upload failed";
        // The phone or browser dropped the connection. Keep the offset and resume
        // automatically when the page is visible or the network returns.
        const transient =
          !navigator.onLine ||
          uploadError instanceof TypeError ||
          /network|fetch|load failed|connection/i.test(message);
        const current = tasksRef.current.find((entry) => entry.id === task.id);
        const retries = (current?.autoRetries ?? 0) + 1;
        patchTask(task.id, {
          status: transient ? "paused" : "error",
          autoResume: transient,
          autoRetries: retries,
          error: message,
        });
        if (transient && retries <= 20) {
          window.setTimeout(() => {
            const latest = tasksRef.current.find((entry) => entry.id === task.id);
            if (
              latest?.status === "paused" &&
              latest.autoResume &&
              navigator.onLine &&
              document.visibilityState === "visible" &&
              !abortRefs.current.has(task.id)
            ) {
              void resumeUpload.current(latest);
            }
          }, 15_000);
        }
      }
    } finally {
      if (abortRefs.current.get(task.id) === controller) {
        abortRefs.current.delete(task.id);
      }
    }
  }

  function startUploads(entries: Dropped[]) {
    if (inShared || !user.canUpload || entries.length === 0) return;
    const existing = new Set(tasksRef.current.map((task) => task.id));
    const created: Task[] = [];
    for (const { file, dir } of entries) {
      const id = uploadIdFor(dir, file, user.id);
      if (existing.has(id)) continue;
      existing.add(id);
      created.push({
        id,
        file,
        name: file.name,
        size: file.size,
        loaded: 0,
        dir,
        status: "uploading",
      });
    }
    if (created.length === 0) {
      toast("Those files are already in the uploads list");
      return;
    }
    setTasks((current) => [...current, ...created]);
    void (async () => {
      for (const task of created) {
        if (skipUploads.current.has(task.id)) continue;
        await uploadOne(task);
      }
      await refreshCurrent();
    })();
  }

  function pauseTask(task: Task) {
    skipUploads.current.add(task.id);
    abortRefs.current.get(task.id)?.abort();
    patchTask(task.id, { status: "paused", autoResume: false });
  }

  async function cancelTask(task: Task) {
    skipUploads.current.add(task.id);
    abortRefs.current.get(task.id)?.abort();
    setTasks((current) => current.filter((entry) => entry.id !== task.id));
    await fetch("/api/upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "abort", id: task.id }),
    }).catch(() => {});
  }

  function resumeTask(task: Task) {
    skipUploads.current.delete(task.id);
    void uploadOne(task);
  }

  resumeUpload.current = async (task) => {
    skipUploads.current.delete(task.id);
    await uploadOne(task);
  };

  useEffect(() => {
    function resume() {
      if (document.visibilityState === "hidden" || !navigator.onLine) return;
      const waiting = tasksRef.current.filter(
        (task) =>
          task.status === "paused" &&
          task.autoResume &&
          !abortRefs.current.has(task.id),
      );
      if (waiting.length === 0) return;
      // Resume one at a time so a queued batch does not stampede the phone link.
      void (async () => {
        for (const task of waiting) {
          const current = tasksRef.current.find((entry) => entry.id === task.id);
          if (!current || current.status !== "paused" || !current.autoResume) continue;
          await resumeUpload.current(current);
        }
      })();
    }
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);

  const uploading = tasks.some((task) => task.status === "uploading");

  useEffect(() => {
    if (!uploading) {
      void wakeLock.current?.release().catch(() => {});
      wakeLock.current = null;
      return;
    }
    if (!("wakeLock" in navigator)) return;
    let cancelled = false;
    const acquire = async () => {
      if (cancelled || document.visibilityState !== "visible" || wakeLock.current) return;
      try {
        const sentinel = await navigator.wakeLock.request("screen");
        if (cancelled) {
          void sentinel.release();
          return;
        }
        wakeLock.current = sentinel;
        sentinel.addEventListener("release", () => {
          wakeLock.current = null;
        });
      } catch {
        /* the browser may refuse; uploads still work */
      }
    };
    void acquire();
    const onVisible = () => {
      void acquire();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [uploading]);

  useEffect(() => {
    if (!uploading) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);

  async function submitDialog(value: string) {
    if (!dialog) return;
    setDialogBusy(true);
    setDialogError("");
    try {
      if (dialog.mode === "mkdir") {
        await operation({ action: "mkdir", dir: path, name: value });
      } else {
        await operation({ action: "rename", path: dialog.item.path, name: value });
      }
      setDialog(null);
    } catch (dialogSubmitError) {
      setDialogError(dialogSubmitError instanceof Error ? dialogSubmitError.message : "Failed");
    } finally {
      setDialogBusy(false);
    }
  }

  async function removeItem(item: Item) {
    setConfirm({
      title: "Move to trash",
      message: `Move “${item.name}” to the trash? You can restore it within 30 days.`,
      action: async () => {
        await mutate({ action: "delete", path: item.path });
        if (viewer?.path === item.path) setViewer(null);
        toast("Moved to trash");
        await refreshCurrent();
      },
    });
  }

  function toggleSelect(itemPath: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(itemPath)) next.delete(itemPath);
      else next.add(itemPath);
      return next;
    });
  }

  function selectAll() {
    setSelected(new Set(displayed.map((item) => item.path)));
  }

  async function runConfirm() {
    if (!confirm) return;
    setConfirmBusy(true);
    setError("");
    try {
      await confirm.action();
      setConfirm(null);
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : "Operation failed");
    } finally {
      setConfirmBusy(false);
    }
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      const overlayOpen = Boolean(dialog || confirm || linkTarget || shareTarget || albumOpen);
      if (event.key === "/" && !typing && !viewer && !overlayOpen) {
        event.preventDefault();
        searchInput.current?.focus();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a" && !typing && !viewer && !overlayOpen) {
        event.preventDefault();
        setSelected(new Set(displayed.map((item) => item.path)));
      }
      if ((event.ctrlKey || event.metaKey) && !typing && !viewer && !overlayOpen) {
        const key = event.key.toLowerCase();
        if (key === "x" && !inShared && user.canUpload && selected.size > 0) {
          event.preventDefault();
          cutSelected();
        } else if (key === "c" && !inShared && user.canUpload && selected.size > 0) {
          event.preventDefault();
          copySelected();
        } else if (key === "v" && !inShared && user.canUpload && clipboard) {
          event.preventDefault();
          void paste();
        }
      }
      if (
        event.key === "Delete" &&
        !typing &&
        !viewer &&
        !overlayOpen &&
        !inShared &&
        user.canUpload &&
        selected.size > 0 &&
        canDeleteSelection
      ) {
        event.preventDefault();
        void bulkDelete();
      }
      if (event.key === "Escape" && !viewer && !overlayOpen && selected.size > 0) {
        setSelected(new Set());
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayed, viewer, dialog, confirm, selected, inShared, clipboard, user.canUpload, linkTarget, shareTarget, albumOpen]);

  async function bulkDelete() {
    if (inShared || !user.canUpload || selected.size === 0) return;
    const paths = Array.from(selected);
    const blocked = displayed.some(
      (item) => selected.has(item.path) && item.canDelete === false,
    );
    if (blocked) {
      setError("Only the owner or an admin can delete some of the selected items");
      return;
    }
    setConfirm({
      title: "Move to trash",
      message: `Move ${paths.length} item(s) to the trash? You can restore them within 30 days.`,
      action: async () => {
        let firstError = "";
        for (const target of paths) {
          try {
            await mutate({ action: "delete", path: target });
          } catch (deleteError) {
            firstError ||= deleteError instanceof Error ? deleteError.message : "Could not delete";
          }
        }
        setSelected(new Set());
        if (firstError) {
          setError(firstError);
        } else {
          toast(`Moved ${paths.length} item(s) to trash`);
        }
        await refreshCurrent();
      },
    });
  }

  function cutSelected() {
    if (inShared || !user.canUpload) return;
    const items = displayed.filter((item) => selected.has(item.path));
    if (items.length === 0) return;
    setClipboard({ items, op: "move" });
    setSelected(new Set());
  }

  function copySelected() {
    if (inShared || !user.canUpload) return;
    const items = displayed.filter((item) => selected.has(item.path));
    if (items.length === 0) return;
    setClipboard({ items, op: "copy" });
    setSelected(new Set());
  }

  async function paste() {
    if (
      clipboardBusy ||
      inShared ||
      !user.canUpload ||
      !clipboard ||
      clipboard.items.length === 0 ||
      !path
    ) {
      return;
    }
    const { items, op } = clipboard;
    // Moving an item into the folder it already lives in would only rename it.
    const targets =
      op === "move"
        ? items.filter(
            (item) => item.path.split("/").slice(0, -1).join("/") !== path,
          )
        : items;
    if (targets.length === 0) {
      setClipboard(null);
      toast("Those items are already in this folder");
      return;
    }
    let firstError = "";
    let done = 0;
    setClipboardBusy(true);
    try {
      for (const item of targets) {
        try {
          await mutate({ action: op, path: item.path, destDir: path });
          done += 1;
        } catch (pasteError) {
          firstError ||= pasteError instanceof Error ? pasteError.message : "Could not paste";
        }
      }
    } finally {
      setClipboardBusy(false);
    }
    // A copy can be pasted again; a move is finished once its items arrive.
    if (op === "move") setClipboard(null);
    if (firstError) setError(firstError);
    if (done) toast(`${op === "move" ? "Moved" : "Copied"} ${done} item(s)`);
    await refreshCurrent();
  }

  function downloadSelected() {
    if (selected.size === 0) return;
    const query = Array.from(selected)
      .map((itemPath) => `path=${encodeURIComponent(itemPath)}`)
      .join("&");
    window.location.assign(`/api/zip?${query}`);
  }

  async function moveInto(draggedPath: string, folderPath: string) {
    if (!user.canUpload || !draggedPath || draggedPath === folderPath) return;
    if (folderPath === "shared" || folderPath.startsWith("shared/")) {
      setError("Shared folders are read-only");
      return;
    }
    try {
      await mutate({ action: "move", path: draggedPath, destDir: folderPath });
      toast("Moved");
      await refreshCurrent();
    } catch (moveError) {
      setError(moveError instanceof Error ? moveError.message : "Could not move");
    }
  }

  async function toggleFavorite(item: Item) {
    try {
      const res = await fetch("/api/favorites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: item.path }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not update favorite");
      setFavoritePaths((current) => {
        const next = new Set(current);
        if (data.favorite) next.add(item.path);
        else next.delete(item.path);
        return next;
      });
      toast(data.favorite ? "Added to favorites" : "Removed from favorites");
      if (mode === "favorites") setRefreshKey((value) => value + 1);
    } catch (favoriteError) {
      setError(favoriteError instanceof Error ? favoriteError.message : "Could not update favorite");
    }
  }

  async function signOut() {
    await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "logout" }),
    });
    router.replace("/login");
    router.refresh();
  }

  function onDragEnter(event: React.DragEvent) {
    event.preventDefault();
    dragDepth.current += 1;
    if (event.dataTransfer.types.includes("Files")) setDragging(true);
  }

  function onDragLeave(event: React.DragEvent) {
    event.preventDefault();
    dragDepth.current -= 1;
    if (dragDepth.current <= 0) {
      dragDepth.current = 0;
      setDragging(false);
    }
  }

  async function onDrop(event: React.DragEvent) {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    setDragOverPath("");
    if (event.dataTransfer.types.includes("application/x-vault-item")) return;
    if (inShared || !user.canUpload) return;
    try {
      const entries = await collectDropped(event.dataTransfer, atRoot ? "public" : path);
      startUploads(entries);
    } catch {
      setError("Could not read the dropped files");
    }
  }

  function ItemActions({ item }: { item: Item }) {
    const itemShared = item.path === "shared" || item.path.startsWith("shared/");
    const itemPrivate = item.path === "private" || item.path.startsWith("private/");
    return (
      <>
        {!item.isDir ? (
          <button
            className={`icon-btn action-favorite ${favoritePaths.has(item.path) ? "active" : ""}`}
            title={favoritePaths.has(item.path) ? "Remove favorite" : "Favorite"}
            onClick={(event) => {
              event.stopPropagation();
              void toggleFavorite(item);
            }}
          >
            {favoritePaths.has(item.path) ? <StarFilledIcon /> : <StarIcon />}
          </button>
        ) : null}
        {!item.isDir ? (
          <a
            className="icon-btn"
            title="Download"
            href={`/api/stream?path=${encodeURIComponent(item.path)}&download=1`}
            onClick={(event) => event.stopPropagation()}
          >
            <DownloadIcon />
          </a>
        ) : (
          <a
            className="icon-btn"
            title="Download folder as ZIP"
            href={`/api/zip?path=${encodeURIComponent(item.path)}`}
            onClick={(event) => event.stopPropagation()}
          >
            <DownloadIcon />
          </a>
        )}
        {!itemShared ? (
          <button
            className="icon-btn"
            title="Temporary link"
            onClick={(event) => {
              event.stopPropagation();
              setLinkTarget(item);
            }}
          >
            <LinkIcon />
          </button>
        ) : null}
        {itemPrivate && item.isDir ? (
          <button
            className="icon-btn"
            title="Share folder"
            onClick={(event) => {
              event.stopPropagation();
              setShareTarget(item);
            }}
          >
            <UsersIcon />
          </button>
        ) : null}
        {!itemShared && user.canUpload ? (
          <button
            className="icon-btn"
            title="Copy"
            onClick={(event) => {
              event.stopPropagation();
              setClipboard({ items: [item], op: "copy" });
            }}
          >
            <CopyIcon />
          </button>
        ) : null}
        {!itemShared && user.canUpload ? (
          <>
            <button
              className="icon-btn"
              title="Rename"
              onClick={(event) => {
                event.stopPropagation();
                setDialog({ mode: "rename", item });
              }}
            >
              <EditIcon />
            </button>
            {item.canDelete !== false ? (
              <button
                className="icon-btn"
                title="Move to trash"
                onClick={(event) => {
                  event.stopPropagation();
                  void removeItem(item);
                }}
              >
                <TrashIcon />
              </button>
            ) : (
              <button
                className="icon-btn"
                title="Only the owner or an admin can delete this"
                disabled
              >
                <TrashIcon />
              </button>
            )}
          </>
        ) : null}
      </>
    );
  }

  return (
    <div
      className="app-shell"
      onDragEnter={onDragEnter}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={onDragLeave}
      onDrop={(event) => void onDrop(event)}
    >
      <aside
        className={`sidebar ${drawerOpen ? "drawer-open" : ""}`}
        id="app-drawer"
        ref={drawerRef}
        role={drawerOpen ? "dialog" : undefined}
        aria-modal={drawerOpen ? true : undefined}
        aria-label="Navigation"
      >
        <a className="brand sidebar-brand" href="/files">
          <img className="brand-logo" src="/covenet-icon.png" alt="" />
          <span>CoveNet</span>
        </a>
        <button
          className="icon-btn drawer-close"
          ref={drawerCloseRef}
          onClick={() => setDrawerOpen(false)}
          aria-label="Close menu"
        >
          <CloseIcon />
        </button>

        <nav
          className="side-nav"
          onClick={(event) => {
            if ((event.target as HTMLElement).closest("a, button")) setDrawerOpen(false);
          }}
        >
          <div className="side-label">Library</div>
          <button
            className={`side-link ${mode === "files" && !inPublic && !inPrivate && !inShared ? "active" : ""}`}
            onClick={() => navigate("")}
          >
            <HomeIcon />
            <span>Files</span>
          </button>
          <button
            className={`side-link ${mode === "recent" ? "active" : ""}`}
            onClick={() => switchMode("recent")}
          >
            <ClockIcon />
            <span>Recent</span>
          </button>
          <a className="side-link" href="/timeline">
            <ImageIcon />
            <span>Timeline</span>
          </a>
          <a className="side-link" href="/albums">
            <ImageIcon />
            <span>Albums</span>
          </a>
          <button
            className={`side-link ${mode === "favorites" ? "active" : ""}`}
            onClick={() => switchMode("favorites")}
          >
            <StarIcon />
            <span>Favorites</span>
          </button>

          <div className="side-label">Spaces</div>
          <button
            className={`side-link ${inPublic ? "active" : ""}`}
            onClick={() => navigate("public")}
          >
            <FolderIcon />
            <span>Public</span>
          </button>
          <button
            className={`side-link ${inPrivate ? "active" : ""}`}
            onClick={() => navigate("private")}
          >
            <LockIcon />
            <span>Private</span>
          </button>
          <button
            className={`side-link ${inShared ? "active" : ""}`}
            onClick={() => navigate("shared")}
          >
            <UsersIcon />
            <span>Shared with me</span>
          </button>

          <div className="side-label">Manage</div>
          <a className="side-link" href="/trash">
            <TrashIcon />
            <span>Trash</span>
          </a>
          <a className="side-link" href="/links">
            <LinkIcon />
            <span>Links</span>
          </a>
          <a className="side-link" href="/profile">
            <UserIcon />
            <span>Profile</span>
          </a>
          {user.role === "admin" ? (
            <a className="side-link" href="/admin">
              <UsersIcon />
              <span>Admin</span>
            </a>
          ) : null}
          <a className="side-link" href="/security">
            <KeyIcon />
            <span>Security</span>
          </a>
        </nav>

        <div className="sidebar-foot">
          <div className="side-user">
            <Avatar user={user} />
            <div className="side-user-meta">
              <strong>{user.displayName || user.username}</strong>
              <span>{user.role === "admin" ? "Administrator" : "Member"}</span>
            </div>
            <button
              className="icon-btn"
              onClick={() => void signOut()}
              title="Sign out"
            >
              <LogoutIcon />
            </button>
          </div>
        </div>
      </aside>
      {drawerOpen ? (
        <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />
      ) : null}

      <div className="app-main">
        <header className="topbar">
          <button
            className="icon-btn menu-btn"
            ref={menuBtnRef}
            onClick={() => setDrawerOpen(true)}
            aria-label="Open menu"
            aria-expanded={drawerOpen}
            aria-controls="app-drawer"
          >
            <MenuIcon />
          </button>
          <a className="brand mobile-brand" href="/files">
            <img className="brand-logo" src="/covenet-icon.png" alt="" />
            <span>CoveNet</span>
          </a>
          <div className="search">
          <SearchIcon />
          <input
            ref={searchInput}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search files and folders  ( / )"
            aria-label="Search"
          />
        </div>
        <div className="grow" />
        <ThemeToggle />
        {user.role === "admin" ? (
          <a className="icon-btn" href="/admin" title="Manage users">
            <UsersIcon />
          </a>
        ) : null}
        <div className="user-menu" ref={menuRef}>
          <button className="user-chip" onClick={() => setMenuOpen((value) => !value)}>
            <Avatar user={user} />
            <span>{user.displayName || user.username}</span>
          </button>
          {menuOpen ? (
            <div className="dropdown">
              <a href="/trash" onClick={() => setMenuOpen(false)}>
                <TrashIcon /> Trash
              </a>
              <a href="/links" onClick={() => setMenuOpen(false)}>
                <LinkIcon /> Links
              </a>
              <a href="/timeline" onClick={() => setMenuOpen(false)}>
                <ImageIcon /> Timeline
              </a>
              <a href="/albums" onClick={() => setMenuOpen(false)}>
                <ImageIcon /> Albums
              </a>
              <a href="/profile" onClick={() => setMenuOpen(false)}>
                <UserIcon /> Profile
              </a>
              <a href="/security" onClick={() => setMenuOpen(false)}>
                <KeyIcon /> Security
              </a>
              {user.role === "admin" ? (
                <a href="/admin" onClick={() => setMenuOpen(false)}>
                  <UsersIcon /> Manage users
                </a>
              ) : null}
              <div className="sep" />
              <button onClick={() => void signOut()}>
                <LogoutIcon /> Sign out
              </button>
            </div>
          ) : null}
        </div>
      </header>

      <main className="container">
        <div className="toolbar">
          {mode === "files" ? (
            <div className="crumbs">
              <span className={path ? "crumb" : "crumb current"} onClick={() => navigate("")}>
                Home
              </span>
              {crumbParts.map((part, index) => {
                const target = crumbParts.slice(0, index + 1).join("/");
                const current = index === crumbParts.length - 1;
                const label =
                  index === 0
                    ? part === "public"
                      ? "Public"
                      : part === "private"
                        ? "Private"
                        : part === "shared"
                          ? "Shared"
                          : part
                    : part;
                return (
                  <span key={target} style={{ display: "contents" }}>
                    <span className="crumb-sep">/</span>
                    <span
                      className={current ? "crumb current" : "crumb"}
                      onClick={() => !current && navigate(target)}
                    >
                      {label}
                    </span>
                  </span>
                );
              })}
              {inPublic ? <span className="pill">Public · everyone</span> : null}
              {inPrivate ? <span className="pill admin">Private · only you</span> : null}
              {inShared ? <span className="pill admin">Shared · read-only</span> : null}
              {homeView ? <span className="pill">Public overview</span> : null}
            </div>
          ) : (
            <div className="crumbs">
              <span className="crumb current">
                {mode === "recent" ? "Recent uploads" : "Favorites"}
              </span>
            </div>
          )}

          <div
            className="toolbar-actions"
            style={homeView || searchResults ? { display: "none" } : undefined}
          >
            {mode === "files" && clipboard && !inShared && user.canUpload ? (
              <>
                <button
                  className={`btn small ${clipboard.op === "move" ? "" : "primary"}`}
                  onClick={() => void paste()}
                  disabled={atRoot || clipboardBusy}
                  title={atRoot ? "Open a folder to paste into" : "Paste (Ctrl+V)"}
                >
                  {clipboard.op === "move" ? <ScissorsIcon /> : <CopyIcon />}
                  Paste{" "}
                  {clipboard.items.length > 1
                    ? `${clipboard.items.length} items`
                    : `“${clipboard.items[0].name}”`}{" "}
                  here
                </button>
                <button
                  className="icon-btn"
                  title="Cancel paste"
                  onClick={() => setClipboard(null)}
                >
                  <CloseIcon />
                </button>
              </>
            ) : null}
            {mode === "files" && !inShared && user.canUpload ? (
              <>
                <button
                  className="btn small"
                  onClick={() => setDialog({ mode: "mkdir" })}
                  disabled={atRoot}
                  title={atRoot ? "Open Public or Private first" : undefined}
                >
                  <PlusIcon /> New folder
                </button>
                {user.canUpload ? (
                  <>
                    <button
                      className="btn small primary"
                      onClick={() => fileInput.current?.click()}
                      disabled={atRoot}
                      title={atRoot ? "Open Public or Private first" : undefined}
                    >
                      <UploadIcon /> Upload
                    </button>
                    <button
                      className="icon-btn"
                      title="Upload folder"
                      disabled={atRoot}
                      onClick={() => folderInput.current?.click()}
                    >
                      <FolderUpIcon />
                    </button>
                    <button
                      className="icon-btn"
                      title="Take photo / record video"
                      disabled={atRoot}
                      onClick={() => cameraInput.current?.click()}
                    >
                      <CameraIcon />
                    </button>
                  </>
                ) : null}
              </>
            ) : null}
            <select
              className="sort-select"
              value={sort}
              onChange={(event) => {
                const next = event.target.value as "name" | "date" | "size";
                setSort(next);
                setSortDir(next === "name" ? "asc" : "desc");
              }}
              aria-label="Sort by"
            >
              <option value="name">Name</option>
              <option value="date">{sortDir === "asc" ? "Oldest" : "Newest"}</option>
              <option value="size">{sortDir === "asc" ? "Smallest" : "Largest"}</option>
            </select>
            <button
              className="icon-btn"
              title={sortDir === "asc" ? "Sort descending" : "Sort ascending"}
              aria-label={sortDir === "asc" ? "Sort descending" : "Sort ascending"}
              onClick={() => setSortDir((current) => (current === "asc" ? "desc" : "asc"))}
            >
              <span aria-hidden="true">{sortDir === "asc" ? "↑" : "↓"}</span>
            </button>
            <div className="segmented">
              <button
                className={`icon-btn ${view === "grid" ? "active" : ""}`}
                onClick={() => setView("grid")}
                title="Grid view"
              >
                <GridIcon />
              </button>
              <button
                className={`icon-btn ${view === "list" ? "active" : ""}`}
                onClick={() => setView("list")}
                title="List view"
              >
                <ListIcon />
              </button>
            </div>
          </div>
        </div>

        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            if (event.target.files) {
              const dir = path || "public";
              startUploads(Array.from(event.target.files).map((file) => ({ file, dir })));
            }
            event.target.value = "";
          }}
        />
        <input
          ref={folderInput}
          type="file"
          multiple
          hidden
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          onChange={(event) => {
            if (event.target.files) {
              const entries = Array.from(event.target.files).map((file) => {
                const relative = (file as File & { webkitRelativePath?: string })
                  .webkitRelativePath || file.name;
                const dirs = relative.split("/").slice(0, -1);
                return { file, dir: [path, ...dirs].filter(Boolean).join("/") };
              });
              startUploads(entries);
            }
            event.target.value = "";
          }}
        />
        <input
          ref={cameraInput}
          type="file"
          accept="image/*,video/*"
          capture="environment"
          hidden
          onChange={(event) => {
            if (event.target.files?.[0]) {
              startUploads([{ file: event.target.files[0], dir: path }]);
            }
            event.target.value = "";
          }}
        />

        {error ? <div className="banner">{error}</div> : null}

        {selected.size > 0 ? (
          <div className="selection-bar">
            <strong>{selected.size} selected</strong>
            <button className="btn small" onClick={downloadSelected}>
              <DownloadIcon /> Download ZIP
            </button>
            {selectedItems.some((item) => item.kind === "image" || item.kind === "video") ? (
              <button className="btn small" onClick={() => setAlbumOpen(true)}>
                <ImageIcon /> Add to album
              </button>
            ) : null}
            {!inShared && user.canUpload ? (
              <button className="btn small" onClick={copySelected} title="Copy (Ctrl+C)">
                <CopyIcon /> Copy
              </button>
            ) : null}
            {!inShared && user.canUpload ? (
              <>
                <button className="btn small" onClick={cutSelected} title="Move (Ctrl+X)">
                  <ScissorsIcon /> Move
                </button>
                <button
                  className="btn small danger"
                  disabled={!canDeleteSelection}
                  title={
                    canDeleteSelection
                      ? undefined
                      : "Only the owner or an admin can delete the selected items"
                  }
                  onClick={() => void bulkDelete()}
                >
                  <TrashIcon /> Delete
                </button>
              </>
            ) : null}
            <button className="btn small ghost" onClick={selectAll}>
              Select all
            </button>
            <span className="grow" />
            <button className="btn small ghost" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          </div>
        ) : null}

        {searchResults ? (
          <>
            <div className="muted" style={{ marginBottom: 8, fontSize: 13 }}>
              {searching
                ? "Searching…"
                : `${searchResults.length} result(s) for “${query.trim()}”`}
            </div>
            <div className="search-filters">
              <select
                className="sort-select"
                value={searchType}
                onChange={(event) => setSearchType(event.target.value)}
                aria-label="Filter by type"
              >
                <option value="">All types</option>
                <option value="image">Photos</option>
                <option value="video">Videos</option>
                <option value="audio">Audio</option>
                <option value="text">Text files</option>
                <option value="pdf">PDFs</option>
                <option value="archive">Archives</option>
                <option value="folder">Folders</option>
              </select>
              <select
                className="sort-select"
                value={searchSince}
                onChange={(event) => setSearchSince(Number(event.target.value))}
                aria-label="Filter by date"
              >
                <option value={0}>Any time</option>
                <option value={7}>Last 7 days</option>
                <option value={30}>Last 30 days</option>
                <option value={365}>Last year</option>
              </select>
            </div>
            {searchTruncated ? (
              <div className="muted" style={{ marginBottom: 12, fontSize: 12 }}>
                Showing the first matches. Refine the search to narrow it down.
              </div>
            ) : null}
          </>
        ) : null}

        {homeView ? (
          <PublicHome
            canUpload={user.canUpload}
            refreshToken={homeRefresh}
            onUpload={() => fileInput.current?.click()}
            onNavigate={navigate}
            onOpen={(item) => setViewer(item)}
          />
        ) : loading || (mode !== "files" && specialLoading) ? (
          <div className="skeleton-grid">
            {Array.from({ length: 12 }).map((_, index) => (
              <div className="skeleton" key={index} />
            ))}
          </div>
        ) : displayed.length === 0 ? (
          <div className="empty">
            <KindIcon kind={mode === "favorites" ? "other" : "folder"} size={34} />
            <strong>
              {searchResults
                ? "No matches"
                : mode === "recent"
                  ? "Nothing recent"
                  : mode === "favorites"
                    ? "No favorites yet"
                    : "This folder is empty"}
            </strong>
            <span>
              {searchResults
                ? "Try a different search."
                : mode === "favorites"
                  ? "Star a file to see it here."
                  : user.canUpload && mode === "files" && !inShared
                    ? "Drag files here or use the Upload button."
                    : "Nothing here yet."}
            </span>
            {!searchResults && mode === "files" && user.canUpload && !inShared ? (
              <button className="btn primary" onClick={() => fileInput.current?.click()} disabled={atRoot}>
                <UploadIcon /> Upload files
              </button>
            ) : null}
          </div>
        ) : view === "grid" ? (
          <div className="grid">
            {visible.map((item) => (
              <div
                className={`card ${selected.has(item.path) ? "selected" : ""} ${
                  cutPaths.has(item.path) ? "cut" : ""
                } ${dragOverPath === item.path ? "drop-target" : ""}`}
                key={item.path}
                onClick={() => openItem(item)}
                role="button"
                tabIndex={0}
                draggable={mode === "files" && !inShared && user.canUpload}
                onDragStart={(event) => {
                  event.dataTransfer.setData("application/x-vault-item", item.path);
                  event.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(event) => {
                  if (!item.isDir) return;
                  if (event.dataTransfer.types.includes("application/x-vault-item")) {
                    event.preventDefault();
                    setDragOverPath(item.path);
                  }
                }}
                onDragLeave={() => {
                  if (dragOverPath === item.path) setDragOverPath("");
                }}
                onDrop={(event) => {
                  if (!item.isDir) return;
                  const dragged = event.dataTransfer.getData("application/x-vault-item");
                  if (!dragged) return;
                  event.preventDefault();
                  event.stopPropagation();
                  setDragOverPath("");
                  void moveInto(dragged, item.path);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") openItem(item);
                }}
              >
                <label className="select-box" onClick={(event) => event.stopPropagation()}>
                  <input
                    type="checkbox"
                    checked={selected.has(item.path)}
                    onChange={() => toggleSelect(item.path)}
                    aria-label={`Select ${item.name}`}
                  />
                </label>
                <Thumb item={item} />
                <div className="card-body">
                  <div className="card-name" title={item.name}>
                    {item.name}
                  </div>
                  <div className="card-meta">
                    {item.isDir ? "Folder" : formatBytes(item.size)} · {formatDate(item.mtime)}
                  </div>
                </div>
                <div className="card-actions">
                  <ItemActions item={item} />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="list">
            <div className="list-head">
              <div>Name</div>
              <div>Size</div>
              <div>Modified</div>
              <div />
            </div>
            {visible.map((item) => (
              <div
                className={`list-row ${selected.has(item.path) ? "selected" : ""} ${
                  cutPaths.has(item.path) ? "cut" : ""
                } ${dragOverPath === item.path ? "drop-target" : ""}`}
                key={item.path}
                onClick={() => openItem(item)}
                draggable={mode === "files" && !inShared && user.canUpload}
                onDragStart={(event) => {
                  event.dataTransfer.setData("application/x-vault-item", item.path);
                  event.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(event) => {
                  if (!item.isDir) return;
                  if (event.dataTransfer.types.includes("application/x-vault-item")) {
                    event.preventDefault();
                    setDragOverPath(item.path);
                  }
                }}
                onDragLeave={() => {
                  if (dragOverPath === item.path) setDragOverPath("");
                }}
                onDrop={(event) => {
                  if (!item.isDir) return;
                  const dragged = event.dataTransfer.getData("application/x-vault-item");
                  if (!dragged) return;
                  event.preventDefault();
                  event.stopPropagation();
                  setDragOverPath("");
                  void moveInto(dragged, item.path);
                }}
              >
                <div className="list-name">
                  <input
                    type="checkbox"
                    className="row-check"
                    checked={selected.has(item.path)}
                    onChange={() => toggleSelect(item.path)}
                    onClick={(event) => event.stopPropagation()}
                    aria-label={`Select ${item.name}`}
                  />
                  <span style={{ color: item.isDir ? "var(--accent)" : "var(--muted)" }}>
                    <KindIcon kind={item.kind} size={18} />
                  </span>
                  <span title={item.name}>{item.name}</span>
                </div>
                <div className="muted">{item.isDir ? "—" : formatBytes(item.size)}</div>
                <div className="muted">{formatDate(item.mtime)}</div>
                <div className="list-actions">
                  <ItemActions item={item} />
                </div>
              </div>
            ))}
          </div>
        )}

        {displayed.length > visibleCount ? (
          <div className="show-more" ref={moreRef}>
            <button className="btn" onClick={() => setVisibleCount((value) => value + PAGE_SIZE)}>
              Show {Math.min(PAGE_SIZE, displayed.length - visibleCount)} more
            </button>
          </div>
        ) : null}
      </main>
      </div>

      {!viewer ? (
        <nav className="mobile-nav" aria-label="Primary">
          <button
            className={mode === "files" && !inShared ? "active" : ""}
            onClick={() => navigate("")}
          >
            <HomeIcon />
            <span>Files</span>
          </button>
          <button
            className={mode === "recent" ? "active" : ""}
            onClick={() => switchMode("recent")}
          >
            <ClockIcon />
            <span>Recent</span>
          </button>
          <button
            className={mode === "favorites" ? "active" : ""}
            onClick={() => switchMode("favorites")}
          >
            <StarIcon />
            <span>Favorites</span>
          </button>
          <button className={inShared ? "active" : ""} onClick={() => navigate("shared")}>
            <UsersIcon />
            <span>Shared</span>
          </button>
          <a href="/trash">
            <TrashIcon />
            <span>Trash</span>
          </a>
        </nav>
      ) : null}

      {tasks.length > 0 ? (
        <div className="uploads" role="status" aria-live="polite">
          <div className="uploads-head">
            <span>Uploads</span>
            <span className="grow" />
            <button
              className="icon-btn"
              onClick={() =>
                setTasks((current) =>
                  current.filter((task) => task.status === "uploading" || task.status === "paused"),
                )
              }
              title="Clear finished"
            >
              <CloseIcon />
            </button>
          </div>
          {uploading || tasks.some((task) => task.status === "paused" && task.autoResume) ? (
            <div className="uploads-note">
              Keep CoveNet open. If your phone pauses the app, uploads resume when you
              return.
            </div>
          ) : null}
          <div className="uploads-list">
            {tasks.map((task) => (
              <div
                className={`upload-row ${task.status === "error" ? "error" : ""}`}
                key={task.id}
              >
                <div className="upload-top">
                  <span className="upload-name" title={`${task.dir}/${task.name}`}>
                    {task.name}
                  </span>
                  {task.status === "done" ? (
                    <span style={{ color: "var(--ok)", fontSize: 12 }}>Done</span>
                  ) : task.status === "error" ? (
                    <>
                      <button className="btn ghost small" onClick={() => resumeTask(task)}>
                        Retry
                      </button>
                      <button className="icon-btn" onClick={() => void cancelTask(task)} title="Cancel">
                        <CloseIcon width={14} height={14} />
                      </button>
                    </>
                  ) : task.status === "paused" ? (
                    <>
                      <button className="btn ghost small" onClick={() => resumeTask(task)}>
                        Resume
                      </button>
                      <button className="icon-btn" onClick={() => void cancelTask(task)} title="Cancel">
                        <CloseIcon width={14} height={14} />
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="muted" style={{ fontSize: 11.5 }}>
                        {formatBytes(task.loaded)} / {formatBytes(task.size)}
                      </span>
                      <button className="btn ghost small" onClick={() => pauseTask(task)}>
                        Pause
                      </button>
                      <button className="icon-btn" onClick={() => void cancelTask(task)} title="Cancel">
                        <CloseIcon width={14} height={14} />
                      </button>
                    </>
                  )}
                </div>
                {task.status === "error" ? (
                  <div className="form-error" style={{ marginTop: 4 }}>
                    {task.error}
                  </div>
                ) : (
                  <>
                    <div className="progress">
                      <span
                        style={{
                          width: `${task.size ? Math.min(100, (task.loaded / task.size) * 100) : 100}%`,
                        }}
                      />
                    </div>
                    {task.status === "paused" && task.autoResume ? (
                      <div className="muted" style={{ marginTop: 4, fontSize: 11.5 }}>
                        Resume automatically when the app is back online.
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {linkTarget ? (
        <LinkDialog item={linkTarget} onClose={() => setLinkTarget(null)} />
      ) : null}

      {shareTarget ? (
        <ShareDialog
          item={shareTarget}
          onClose={() => setShareTarget(null)}
          onSaved={() => void refreshCurrent()}
        />
      ) : null}

      {albumOpen ? (
        <AlbumPicker
          items={selectedItems.filter((item) => item.kind === "image" || item.kind === "video")}
          onClose={() => setAlbumOpen(false)}
        />
      ) : null}

      {viewer ? (
        <Viewer
          items={displayed}
          current={viewer}
          onClose={closeViewer}
          onSelect={selectViewer}
          canEditPrivate={user.canUpload}
        />
      ) : null}

      {dialog ? (
        <PromptDialog
          title={dialog.mode === "mkdir" ? "New folder" : "Rename"}
          label={dialog.mode === "mkdir" ? "Folder name" : "New name"}
          initial={dialog.mode === "rename" ? dialog.item.name : ""}
          confirmLabel={dialog.mode === "mkdir" ? "Create" : "Rename"}
          busy={dialogBusy}
          error={dialogError}
          onSubmit={(value) => void submitDialog(value)}
          onClose={() => {
            setDialog(null);
            setDialogError("");
          }}
        />
      ) : null}

      {confirm ? (
        <ConfirmDialog
          title={confirm.title}
          message={confirm.message}
          busy={confirmBusy}
          onConfirm={() => void runConfirm()}
          onClose={() => setConfirm(null)}
        />
      ) : null}

      {toasts.length > 0 ? (
        <div className="toasts" aria-live="polite">
          {toasts.map((entry) => (
            <div className="toast" key={entry.id}>
              {entry.text}
            </div>
          ))}
        </div>
      ) : null}

      {dragging && user.canUpload && !inShared ? (
        <div className="drop-overlay">
          <div className="drop-box">
            <UploadIcon width={34} height={34} />
            <div>
              {atRoot
                ? "Drop files to upload to Public"
                : `Drop files or folders to upload to ${
                    inPublic ? "Public" : "Private"
                  }${
                    path.split("/").length > 1
                      ? `/${path.split("/").slice(1).join("/")}`
                      : ""
                  }`}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
