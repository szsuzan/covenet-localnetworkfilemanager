import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { compareSync, hashSync } from "bcryptjs";

const dataDir = path.join(process.cwd(), "data");
fs.mkdirSync(dataDir, { recursive: true });

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  can_upload INTEGER NOT NULL DEFAULT 1,
  disabled INTEGER NOT NULL DEFAULT 0,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  totp_secret TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  totp_pending TEXT,
  totp_last_step INTEGER NOT NULL DEFAULT 0,
  display_name TEXT,
  bio TEXT,
  avatar_ver INTEGER NOT NULL DEFAULT 0,
  quota_bytes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS favorites (
  user_id INTEGER NOT NULL,
  path TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, path)
);
CREATE TABLE IF NOT EXISTS watch_progress (
  user_id INTEGER NOT NULL,
  path TEXT NOT NULL,
  position REAL NOT NULL,
  duration REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, path)
);
CREATE TABLE IF NOT EXISTS shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL,
  path TEXT NOT NULL,
  grantee_id INTEGER NOT NULL,
  permission TEXT NOT NULL DEFAULT 'read',
  created_at INTEGER NOT NULL,
  UNIQUE (owner_id, path, grantee_id)
);
CREATE INDEX IF NOT EXISTS shares_grantee ON shares(grantee_id);
CREATE INDEX IF NOT EXISTS shares_owner ON shares(owner_id, path);
CREATE TABLE IF NOT EXISTS public_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  owner_id INTEGER NOT NULL,
  path TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS public_links_owner ON public_links(owner_id);
CREATE INDEX IF NOT EXISTS public_links_expiry ON public_links(expires_at);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  username TEXT,
  action TEXT NOT NULL,
  target TEXT,
  ip TEXT,
  user_agent TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_at ON audit_log(at);
CREATE TABLE IF NOT EXISTS login_throttle (
  key TEXT PRIMARY KEY,
  fails INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  locked_until INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS public_owners (
  path TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS public_owners_owner ON public_owners(owner_id);
CREATE TABLE IF NOT EXISTS media_meta (
  path TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  taken_at INTEGER,
  camera TEXT,
  width INTEGER,
  height INTEGER,
  kind TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS media_meta_taken ON media_meta(taken_at);
CREATE TABLE IF NOT EXISTS file_hashes (
  path TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  hash TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS file_hashes_hash ON file_hashes(hash);
CREATE TABLE IF NOT EXISTS albums (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS albums_owner ON albums(owner_id);
CREATE TABLE IF NOT EXISTS album_items (
  album_id INTEGER NOT NULL,
  path TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  owner_id INTEGER NOT NULL,
  PRIMARY KEY (album_id, owner_id, path),
  FOREIGN KEY (album_id) REFERENCES albums(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS album_items_album ON album_items(album_id);
CREATE TABLE IF NOT EXISTS album_shares (
  album_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  can_upload INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (album_id, user_id),
  FOREIGN KEY (album_id) REFERENCES albums(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS media_edits (
  path TEXT PRIMARY KEY,
  rotate INTEGER NOT NULL DEFAULT 0,
  straighten REAL NOT NULL DEFAULT 0,
  brightness REAL NOT NULL DEFAULT 1,
  crop TEXT NOT NULL DEFAULT 'none',
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS recovery_codes (
  user_id INTEGER NOT NULL,
  code_hash TEXT NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);
`;

const globalForDb = globalThis as unknown as { __coveDb?: DatabaseSync };

function ensureColumn(
  database: DatabaseSync,
  table: string,
  column: string,
  definition: string,
) {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
  }>;
  if (!columns.some((entry) => entry.name === column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/** Rebuild album_items so two members can store the same virtual path. */
function migrateAlbumItemsPk(database: DatabaseSync) {
  const row = database
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'album_items'")
    .get() as { sql: string } | undefined;
  if (!row || row.sql.includes("PRIMARY KEY (album_id, owner_id, path)")) return;

  database.exec("PRAGMA foreign_keys = OFF");
  try {
    database.exec("BEGIN");
    database.exec(`
      CREATE TABLE album_items_new (
        album_id INTEGER NOT NULL,
        path TEXT NOT NULL,
        added_at INTEGER NOT NULL,
        owner_id INTEGER NOT NULL,
        PRIMARY KEY (album_id, owner_id, path),
        FOREIGN KEY (album_id) REFERENCES albums(id) ON DELETE CASCADE
      )`);
    database.exec(`
      INSERT INTO album_items_new (rowid, album_id, path, added_at, owner_id)
      SELECT i.rowid, i.album_id, i.path, i.added_at, COALESCE(i.owner_id, a.owner_id)
      FROM album_items i JOIN albums a ON a.id = i.album_id`);
    database.exec("DROP TABLE album_items");
    database.exec("ALTER TABLE album_items_new RENAME TO album_items");
    database.exec("CREATE INDEX IF NOT EXISTS album_items_album ON album_items(album_id)");
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  } finally {
    database.exec("PRAGMA foreign_keys = ON");
  }
}

function open(): DatabaseSync {
  if (globalForDb.__coveDb) return globalForDb.__coveDb;
  const database = new DatabaseSync(path.join(dataDir, "app.db"));
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA busy_timeout = 5000");
  database.exec("PRAGMA foreign_keys = ON");
  database.exec("PRAGMA synchronous = NORMAL");
  database.exec(SCHEMA);

  // Migrations for databases created before these columns existed.
  ensureColumn(database, "users", "must_change_password", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(database, "users", "totp_secret", "TEXT");
  ensureColumn(database, "users", "totp_enabled", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(database, "users", "totp_pending", "TEXT");
  ensureColumn(database, "users", "totp_last_step", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(database, "users", "display_name", "TEXT");
  ensureColumn(database, "users", "bio", "TEXT");
  ensureColumn(database, "users", "avatar_ver", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(database, "users", "quota_bytes", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(database, "album_items", "owner_id", "INTEGER");
  migrateAlbumItemsPk(database);
  ensureColumn(database, "sessions", "last_seen", "INTEGER NOT NULL DEFAULT 0");
  database.prepare("UPDATE sessions SET last_seen = ? WHERE last_seen = 0").run(Date.now());

  const seeded = database.prepare("SELECT COUNT(*) AS c FROM users").get() as {
    c: number;
  };
  if (seeded.c === 0) {
    const username = process.env.ADMIN_USERNAME || "admin";
    const password = process.env.ADMIN_PASSWORD;
    if (
      !password ||
      ["admin123", "change-me-before-first-start", "change-me", "password"].includes(password)
    ) {
      throw new Error("Set a strong ADMIN_PASSWORD before creating the first admin account");
    }
    database
      .prepare(
        `INSERT INTO users (username, password_hash, role, can_upload, must_change_password, created_at)
         VALUES (?, ?, 'admin', 1, 1, ?)`,
      )
      .run(username, hashSync(password, 12), Date.now());
    console.log(
      `[init] created admin account "${username}" — you will be asked to change its password`,
    );
  } else {
    // Force a password change if the seeded admin still has the configured default password.
    const username = process.env.ADMIN_USERNAME || "admin";
    const defaultPassword = process.env.ADMIN_PASSWORD;
    const admin = defaultPassword
      ? (database
          .prepare("SELECT id, password_hash FROM users WHERE username = ?")
          .get(username) as { id: number; password_hash: string } | undefined)
      : undefined;
    if (admin && defaultPassword && compareSync(defaultPassword, admin.password_hash)) {
      database
        .prepare("UPDATE users SET must_change_password = 1 WHERE id = ?")
        .run(admin.id);
    }
  }

  database.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
  database
    .prepare("DELETE FROM login_throttle WHERE first_at < ?")
    .run(Date.now() - 7 * 24 * 60 * 60 * 1000);
  globalForDb.__coveDb = database;
  return database;
}

export function db(): DatabaseSync {
  return open();
}

export type UserRow = {
  id: number;
  username: string;
  password_hash: string;
  role: "admin" | "user";
  can_upload: number;
  disabled: number;
  must_change_password: number;
  totp_secret: string | null;
  totp_enabled: number;
  totp_pending: string | null;
  display_name: string | null;
  bio: string | null;
  avatar_ver: number;
  quota_bytes: number;
  created_at: number;
};

export type SessionUser = {
  id: number;
  username: string;
  role: "admin" | "user";
  canUpload: boolean;
  mustChangePassword: boolean;
  totpEnabled: boolean;
  displayName: string | null;
  bio: string | null;
  avatarVersion: number;
  quotaBytes: number;
};
