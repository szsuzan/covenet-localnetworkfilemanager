"use client";

import { useEffect, useRef, useState } from "react";
import type { SessionUser } from "./types";

export default function Avatar({
  user,
  className = "",
}: {
  user: SessionUser;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const imageRef = useRef<HTMLImageElement>(null);
  const classes = `avatar${className ? ` ${className}` : ""}`;

  useEffect(() => {
    setFailed(false);
    const image = imageRef.current;
    // The image may have failed before hydration, when onError was not attached.
    if (image?.complete && image.naturalWidth === 0) setFailed(true);
  }, [user.avatarVersion]);

  if (user.avatarVersion > 0 && !failed) {
    return (
      <img
        ref={imageRef}
        className={`${classes} avatar-img`}
        src={`/api/avatar/${user.id}?v=${user.avatarVersion}`}
        alt=""
        onError={() => setFailed(true)}
      />
    );
  }
  return <span className={classes}>{(user.displayName || user.username).slice(0, 1)}</span>;
}
