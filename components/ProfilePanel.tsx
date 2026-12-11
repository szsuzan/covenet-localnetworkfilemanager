"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { SessionUser } from "./types";
import Avatar from "./Avatar";
import { CameraIcon, TrashIcon } from "./icons";

export default function ProfilePanel({ user }: { user: SessionUser }) {
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const [displayName, setDisplayName] = useState(user.displayName || "");
  const [bio, setBio] = useState(user.bio || "");
  const [avatarVersion, setAvatarVersion] = useState(user.avatarVersion);
  const [preview, setPreview] = useState("");
  const [removeAvatar, setRemoveAvatar] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const current = { ...user, displayName: displayName || null, avatarVersion };

  function pick(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError("");
    setNotice("");
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) {
      setError("Choose a PNG, JPEG or WebP image");
      event.target.value = "";
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      setError("Image must be under 4 MB");
      event.target.value = "";
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setPreview(String(reader.result || ""));
      setRemoveAvatar(false);
    };
    reader.readAsDataURL(file);
    event.target.value = "";
  }

  function dropAvatar() {
    setPreview("");
    setRemoveAvatar(true);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName,
          bio,
          avatar: preview || undefined,
          removeAvatar,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not save your profile");
      setPreview("");
      setRemoveAvatar(false);
      if (Number.isFinite(data.avatarVersion)) setAvatarVersion(Number(data.avatarVersion));
      setNotice("Profile saved");
      router.refresh();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save your profile");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>Profile</h1>
      </div>
      <div className="profile-card panel">
        <form className="profile-form" onSubmit={(event) => void save(event)}>
          <div className="profile-avatar">
            {preview ? (
              <img className="avatar avatar-img" src={preview} alt="" />
            ) : (
              <Avatar user={current} />
            )}
            <div className="profile-avatar-actions">
              <button
                type="button"
                className="btn small"
                onClick={() => fileInput.current?.click()}
              >
                <CameraIcon /> Change photo
              </button>
              {avatarVersion > 0 || preview ? (
                <button type="button" className="btn small ghost" onClick={dropAvatar}>
                  <TrashIcon /> Remove
                </button>
              ) : null}
              <span className="muted" style={{ fontSize: 11.5 }}>
                PNG, JPEG or WebP, up to 4 MB.
              </span>
            </div>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={pick}
            />
          </div>

          <div className="field">
            <label htmlFor="profile-name">Display name</label>
            <input
              id="profile-name"
              value={displayName}
              maxLength={60}
              placeholder={user.username}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="profile-bio">About</label>
            <textarea
              id="profile-bio"
              value={bio}
              maxLength={300}
              placeholder="A short note about you"
              onChange={(event) => setBio(event.target.value)}
            />
          </div>

          <div className="muted" style={{ fontSize: 12 }}>
            Signed in as <strong>{user.username}</strong>. The username cannot be changed.
            Password and two-factor settings are under{" "}
            <a href="/security">Security</a>.
          </div>

          {error ? <div className="form-error">{error}</div> : null}
          {notice ? <div className="banner">{notice}</div> : null}

          <div>
            <button className="btn primary" disabled={busy}>
              {busy ? "Saving…" : "Save profile"}
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
