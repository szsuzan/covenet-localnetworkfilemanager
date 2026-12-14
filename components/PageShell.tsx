"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { SessionUser } from "./types";
import ThemeToggle from "./ThemeToggle";
import Avatar from "./Avatar";
import {
  ClockIcon,
  CloseIcon,
  FolderIcon,
  HomeIcon,
  ImageIcon,
  KeyIcon,
  LinkIcon,
  LockIcon,
  LogoutIcon,
  MenuIcon,
  SearchIcon,
  StarIcon,
  TrashIcon,
  UserIcon,
  UsersIcon,
} from "./icons";

export type ShellSection =
  | "files"
  | "timeline"
  | "albums"
  | "recent"
  | "favorites"
  | "trash"
  | "links"
  | "profile"
  | "admin"
  | "security";

export default function PageShell({
  user,
  active,
  children,
}: {
  user: SessionUser;
  active: ShellSection;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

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

  async function signOut() {
    await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "logout" }),
    });
    router.replace("/login");
    router.refresh();
  }

  function search(event: React.FormEvent) {
    event.preventDefault();
    const value = query.trim();
    router.push(value ? `/files?q=${encodeURIComponent(value)}` : "/files");
  }

  return (
    <div className="app-shell">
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
          <a className={`side-link ${active === "files" ? "active" : ""}`} href="/files">
            <HomeIcon />
            <span>Files</span>
          </a>
          <a
            className={`side-link ${active === "recent" ? "active" : ""}`}
            href="/files?view=recent"
          >
            <ClockIcon />
            <span>Recent</span>
          </a>
          <a className={`side-link ${active === "timeline" ? "active" : ""}`} href="/timeline">
            <ImageIcon />
            <span>Timeline</span>
          </a>
          <a className={`side-link ${active === "albums" ? "active" : ""}`} href="/albums">
            <ImageIcon />
            <span>Albums</span>
          </a>
          <a
            className={`side-link ${active === "favorites" ? "active" : ""}`}
            href="/files?view=favorites"
          >
            <StarIcon />
            <span>Favorites</span>
          </a>

          <div className="side-label">Spaces</div>
          <a className="side-link" href="/files?path=public">
            <FolderIcon />
            <span>Public</span>
          </a>
          <a className="side-link" href="/files?path=private">
            <LockIcon />
            <span>Private</span>
          </a>
          <a className="side-link" href="/files?path=shared">
            <UsersIcon />
            <span>Shared with me</span>
          </a>

          <div className="side-label">Manage</div>
          <a className={`side-link ${active === "trash" ? "active" : ""}`} href="/trash">
            <TrashIcon />
            <span>Trash</span>
          </a>
          <a className={`side-link ${active === "links" ? "active" : ""}`} href="/links">
            <LinkIcon />
            <span>Links</span>
          </a>
          <a className={`side-link ${active === "profile" ? "active" : ""}`} href="/profile">
            <UserIcon />
            <span>Profile</span>
          </a>
          {user.role === "admin" ? (
            <a className={`side-link ${active === "admin" ? "active" : ""}`} href="/admin">
              <UsersIcon />
              <span>Admin</span>
            </a>
          ) : null}
          <a
            className={`side-link ${active === "security" ? "active" : ""}`}
            href="/security"
          >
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
            <button className="icon-btn" onClick={() => void signOut()} title="Sign out">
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
          <form className="search" onSubmit={search}>
            <SearchIcon />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search files and folders"
              aria-label="Search"
            />
          </form>
          <div className="grow" />
          <ThemeToggle />
          <div className="user-menu" ref={menuRef}>
            <button className="user-chip" onClick={() => setMenuOpen((value) => !value)}>
              <Avatar user={user} />
              <span>{user.displayName || user.username}</span>
            </button>
            {menuOpen ? (
              <div className="dropdown">
                <a href="/profile" onClick={() => setMenuOpen(false)}>
                  <UserIcon /> Profile
                </a>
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
                <a href="/security" onClick={() => setMenuOpen(false)}>
                  <KeyIcon /> Security
                </a>
                {user.role === "admin" ? (
                  <a href="/admin" onClick={() => setMenuOpen(false)}>
                    <UsersIcon /> Admin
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

        <main className="container">{children}</main>
      </div>

      <nav className="mobile-nav" aria-label="Primary">
        <a className={active === "files" ? "active" : ""} href="/files">
          <HomeIcon />
          <span>Files</span>
        </a>
        <a className={active === "recent" ? "active" : ""} href="/files?view=recent">
          <ClockIcon />
          <span>Recent</span>
        </a>
        <a className={active === "favorites" ? "active" : ""} href="/files?view=favorites">
          <StarIcon />
          <span>Favorites</span>
        </a>
        <a href="/files?path=shared">
          <UsersIcon />
          <span>Shared</span>
        </a>
        <a className={active === "trash" ? "active" : ""} href="/trash">
          <TrashIcon />
          <span>Trash</span>
        </a>
      </nav>
    </div>
  );
}
