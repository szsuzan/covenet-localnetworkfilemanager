"use client";

import { useState } from "react";

export default function PublicCopy() {
  const [copied, setCopied] = useState(false);

  async function copy() {
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy this link and open it in Safari or Chrome:", url);
    }
  }

  return (
    <button className="btn small" onClick={() => void copy()}>
      {copied ? "Copied" : "Copy link"}
    </button>
  );
}
