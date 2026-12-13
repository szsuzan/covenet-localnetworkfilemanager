"use client";

import { useEffect, useRef, useState } from "react";
import { KindIcon } from "./icons";
import { sizedThumbSet } from "./thumb";

export default function PublicThumb({
  src,
  kind,
}: {
  src?: string;
  kind: string;
}) {
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLImageElement>(null);

  useEffect(() => {
    // A 404 can arrive before hydration, so onError never fires.
    const img = ref.current;
    if (img && img.complete && img.naturalWidth === 0) setFailed(true);
  }, [src]);

  if (!src || failed) {
    return (
      <span className="kind-icon">
        <KindIcon kind={kind} size={18} />
      </span>
    );
  }
  return (
    <img
      ref={ref}
      className="link-thumb"
      src={src}
      srcSet={sizedThumbSet(src)}
      sizes="(max-width: 720px) 30vw, 140px"
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}
