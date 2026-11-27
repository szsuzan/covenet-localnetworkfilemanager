import type { Metadata } from "next";
import { formatBytes, formatDate } from "@/components/format";
import { resolveLink } from "@/lib/links";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "CoveNet — shared file",
  robots: { index: false, follow: false },
};

export default async function SharedFilePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  let link: ReturnType<typeof resolveLink> | null = null;
  try {
    link = resolveLink(token);
  } catch {
    link = null;
  }

  return (
    <main className="link-page">
      <div className="link-card">
        <a className="brand link-brand" href="/">
          <img className="brand-logo" src="/covenet-icon.png" alt="" />
          <span>CoveNet</span>
        </a>
        {link ? (
          <>
            <h1>{link.name}</h1>
            <p className="muted">
              {formatBytes(link.size)} · expires {formatDate(link.expiresAt)}
            </p>
            <a
              className="btn primary link-download"
              href={`/s/${encodeURIComponent(token)}/download`}
            >
              Download file
            </a>
            <p className="link-hint">
              Anyone with this link can download this file until it expires.
            </p>
          </>
        ) : (
          <>
            <h1>Link expired</h1>
            <p className="muted">
              This link is no longer valid. Ask the sender for a new one.
            </p>
          </>
        )}
      </div>
    </main>
  );
}
