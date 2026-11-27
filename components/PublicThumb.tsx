"use client";

import { useState } from "react";
import { KindIcon } from "./icons";

export default function PublicThumb({
  src,
  kind,
}: {
  src?: string;
  kind: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <KindIcon kind={kind} size={18} />;
  return (
    <img
      className="link-entry-thumb"
      src={src}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}
