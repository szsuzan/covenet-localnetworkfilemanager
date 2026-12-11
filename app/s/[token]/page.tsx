import fs from "node:fs";
import type { Dirent } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { formatBytes, formatDate } from "@/components/format";
import { KindIcon } from "@/components/icons";
import PublicCopy from "@/components/PublicCopy";
import PublicThumb from "@/components/PublicThumb";
import OpenInBrowser from "@/components/OpenInBrowser";
import { extension, isInlineSafe, kindOf } from "@/lib/kinds";
import { resolveLink, type LinkTarget } from "@/lib/links";
import { sidecarSubs } from "@/lib/subs";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "CoveNet — shared files",
  robots: { index: false, follow: false },
};

const MAX_ENTRIES = 500;

type Entry = {
  name: string;
  rel: string;
  isDir: boolean;
  size: number;
  mtime: number;
  kind: string;
};

function href(token: string, sub?: string) {
  return `/s/${token}${sub ? `?p=${encodeURIComponent(sub)}` : ""}`;
}

function thumbHref(token: string, parts: string[], mtime: number) {
  const query = new URLSearchParams();
  if (parts.length) query.set("p", parts.join("/"));
  query.set("v", String(Math.floor(mtime)));
  return `/s/${token}/thumb?${query.toString()}`;
}

function Brand() {
  return (
    <div className="brand link-brand">
      <img className="brand-logo" src="/covenet-icon.png" alt="" />
      <span>CoveNet</span>
    </div>
  );
}

function Crumbs({ token, target }: { token: string; target: LinkTarget }) {
  const trail: Array<{ label: string; href?: string }> = [];
  const folders = target.isDir ? target.parts : target.parts.slice(0, -1);

  if (target.isDir) {
    if (folders.length === 0) {
      trail.push({ label: target.rootName });
    } else {
      trail.push({ label: target.rootName, href: href(token) });
      folders.forEach((part, index) => {
        const rel = folders.slice(0, index + 1).join("/");
        trail.push({
          label: part,
          href: index === folders.length - 1 ? undefined : href(token, rel),
        });
      });
    }
  } else if (target.parts.length === 0) {
    trail.push({ label: target.name });
  } else {
    trail.push({ label: target.rootName, href: href(token) });
    folders.forEach((part, index) => {
      const rel = folders.slice(0, index + 1).join("/");
      trail.push({ label: part, href: href(token, rel) });
    });
    trail.push({ label: target.name });
  }

  return (
    <nav className="link-crumbs" aria-label="Breadcrumb">
      {trail.map((item, index) => (
        <span key={`${item.label}-${index}`} className="link-crumb">
          {index > 0 ? <span className="link-crumb-sep">/</span> : null}
          {item.href ? <a href={item.href}>{item.label}</a> : <span>{item.label}</span>}
        </span>
      ))}
    </nav>
  );
}

async function listFolder(target: LinkTarget) {
  const entries: Entry[] = [];
  let truncated = false;
  let names: Dirent[] = [];
  try {
    names = await fs.promises.readdir(target.abs, { withFileTypes: true });
  } catch {
    names = [];
  }
  for (const entry of names) {
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    if (entries.length >= MAX_ENTRIES) {
      truncated = true;
      break;
    }
    const stat = await fs.promises.stat(path.join(target.abs, entry.name)).catch(() => null);
    if (!stat) continue;
    if (!stat.isFile() && !stat.isDirectory()) continue;
    entries.push({
      name: entry.name,
      rel: [...target.parts, entry.name].join("/"),
      isDir: stat.isDirectory(),
      size: stat.size,
      mtime: stat.mtimeMs,
      kind: kindOf(entry.name, stat.isDirectory()),
    });
  }
  entries.sort(
    (a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name),
  );
  return { entries, truncated };
}

function Preview({ token, target }: { token: string; target: LinkTarget }) {
  const kind = kindOf(target.name);
  if (!isInlineSafe(target.name)) return null;
  const src = `/s/${token}/view${target.parts.length ? `?p=${encodeURIComponent(target.parts.join("/"))}` : ""}`;

  if (kind === "image") {
    return <img className="link-preview-image" src={src} alt={target.name} />;
  }
  if (kind === "video") {
    return (
      <video
        className="link-preview-video"
        src={src}
        controls
        playsInline
        preload="metadata"
      />
    );
  }
  if (kind === "audio") {
    return <audio className="link-preview-audio" src={src} controls preload="metadata" />;
  }
  if (kind === "pdf") {
    return <iframe className="link-preview-doc" src={src} title={target.name} />;
  }
  return null;
}

function InAppNotice() {
  return (
    <div className="link-inapp">
      <strong>Opened in an in-app browser</strong>
      <span>
        Messenger and other apps often block downloads. Open the link in your
        default browser, or copy it into Safari or Chrome.
      </span>
      <div className="link-inapp-actions">
        <OpenInBrowser />
        <PublicCopy />
      </div>
    </div>
  );
}

export default async function SharedFilePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ p?: string }>;
}) {
  const { token } = await params;
  const { p } = await searchParams;

  let target: LinkTarget;
  try {
    target = resolveLink(token, p);
  } catch {
    return (
      <main className="link-page">
        <div className="link-card">
          <Brand />
          <h1>This link is no longer available</h1>
          <p className="muted">
            It may have expired, or the file may have been removed. Ask the sender
            for a new link.
          </p>
        </div>
      </main>
    );
  }

  const ua = (await headers()).get("user-agent") || "";
  const inApp =
    /FBAN|FBAV|FB_IAB|Messenger|Instagram|WhatsApp|Line\/|MicroMessenger|Snapchat/i.test(ua);

  if (target.isDir) {
    const { entries, truncated } = await listFolder(target);
    const current = target.parts.join("/");
    return (
      <main className="link-page">
        <div className="link-card wide">
          <Brand />
          {inApp ? <InAppNotice /> : null}
          {target.parts.length > 0 ? <Crumbs token={token} target={target} /> : null}
          <div className="link-folder-head">
            <h1>{target.name}</h1>
            <span className="muted">Folder · expires {formatDate(target.expiresAt)}</span>
          </div>
          {entries.length === 0 ? (
            <p className="muted">This folder is empty.</p>
          ) : (
            <div className="link-grid">
              {entries.map((entry) => (
                <a className="link-tile" href={href(token, entry.rel)} key={entry.rel}>
                  <span className="link-tile-thumb">
                    <PublicThumb
                      kind={entry.kind}
                      src={
                        ["image", "video", "pdf", "folder"].includes(entry.kind)
                          ? thumbHref(token, entry.rel.split("/"), entry.mtime)
                          : undefined
                      }
                    />
                    {entry.kind === "video" ? (
                      <span className="link-tile-play" aria-hidden="true">
                        ▶
                      </span>
                    ) : null}
                  </span>
                  <span className="link-tile-name" title={entry.name}>
                    {entry.name}
                  </span>
                  <span className="link-tile-meta">
                    {entry.isDir ? "Folder" : formatBytes(entry.size)}
                  </span>
                </a>
              ))}
            </div>
          )}
          {truncated ? (
            <p className="muted">Showing the first {MAX_ENTRIES} entries.</p>
          ) : null}
          <div className="link-actions">
            <a
              className="btn primary"
              href={`/s/${token}/zip${current ? `?p=${encodeURIComponent(current)}` : ""}`}
              download
            >
              Download folder (.zip)
            </a>
          </div>
          <p className="link-hint">
            Anyone with this link can browse and download this folder until it
            expires.
          </p>
        </div>
      </main>
    );
  }

  const kind = kindOf(target.name);
  const ext = extension(target.name);
  const textPreview =
    kind === "text" && isInlineSafe(target.name) && target.size <= 512 * 1024
      ? await fs.promises.readFile(target.abs, "utf8").catch(() => null)
      : null;
  const playableVideo = kind === "video" && (isInlineSafe(target.name) || ext === "mov");
  const canPreview =
    textPreview !== null ||
    kind === "video" ||
    (["image", "audio", "pdf"].includes(kind) && isInlineSafe(target.name));
  const parent = target.parts.slice(0, -1).join("/");
  const query = target.parts.length
    ? `?p=${encodeURIComponent(target.parts.join("/"))}`
    : "";
  const view = `/s/${token}/view${query}`;
  const thumb = thumbHref(token, target.parts, target.mtime);
  const download = `/s/${token}/download${query}`;
  const subtitles = playableVideo ? await sidecarSubs(target.abs) : [];
  const subtitleBase = `/s/${token}/subs${query ? `${query}&` : "?"}`;

  return (
    <main className="link-page">
      <div className={`link-card ${canPreview ? "wide" : ""}`}>
        <Brand />
        {inApp ? <InAppNotice /> : null}
        {target.parts.length > 0 ? <Crumbs token={token} target={target} /> : null}
        <h1>{target.name}</h1>
        <p className="muted">
          {formatBytes(target.size)} · expires {formatDate(target.expiresAt)}
        </p>
        {canPreview ? (
          kind === "text" ? (
            <pre className="link-preview-text">{textPreview}</pre>
          ) : kind === "video" ? (
            playableVideo ? (
              <>
                <video
                  className="link-preview-video"
                  src={view}
                  poster={thumb}
                  controls
                  playsInline
                  preload="metadata"
                >
                  {subtitles.map((sub) => (
                    <track
                      key={sub.name}
                      kind="subtitles"
                      src={`${subtitleBase}sub=${encodeURIComponent(sub.name)}`}
                      srcLang={sub.lang}
                      label={sub.label}
                      default={sub.default}
                    />
                  ))}
                </video>
                <p className="link-preview-note">
                  If the video does not play in this browser, download it.
                </p>
              </>
            ) : (
              <>
                <img className="link-preview-image" src={thumb} alt={target.name} />
                <p className="link-preview-note">
                  This video format may not play in a browser. Download it to watch.
                </p>
              </>
            )
          ) : (
            <Preview token={token} target={target} />
          )
        ) : (
          <div className="link-no-preview">
            <KindIcon kind={kind} size={26} />
            <span className="muted">Preview is not available. Download the file to open it.</span>
          </div>
        )}
        <div className="link-actions">
          <a className="btn primary" href={download} download>
            Download file
          </a>
          {target.parts.length > 0 ? (
            <a className="btn ghost" href={href(token, parent)}>
              Back to folder
            </a>
          ) : null}
        </div>
        <p className="link-hint">
          Anyone with this link can view and download this file until it expires.
        </p>
      </div>
    </main>
  );
}
