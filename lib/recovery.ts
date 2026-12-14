import crypto from "node:crypto";
import { db } from "./db";

const COUNT = 10;

function normalize(code: string) {
  return code.replace(/[^0-9]/g, "");
}

function digest(code: string) {
  return crypto.createHash("sha256").update(normalize(code)).digest("hex");
}

/** Replace a user's recovery codes and return the plaintext codes once. */
export function generateRecoveryCodes(userId: number) {
  const codes: string[] = [];
  for (let i = 0; i < COUNT; i += 1) {
    const code = String(crypto.randomInt(0, 10_000_000_000)).padStart(10, "0");
    codes.push(`${code.slice(0, 5)}-${code.slice(5)}`);
  }
  const database = db();
  database.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(userId);
  const insert = database.prepare(
    "INSERT INTO recovery_codes (user_id, code_hash, used_at, created_at) VALUES (?, ?, NULL, ?)",
  );
  const now = Date.now();
  for (const code of codes) insert.run(userId, digest(code), now);
  return codes;
}

/** Consume a recovery code. Each code works once. */
export function verifyRecoveryCode(userId: number, code: string) {
  const normalized = normalize(code);
  if (normalized.length !== 10) return false;
  const info = db()
    .prepare(
      "UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL",
    )
    .run(Date.now(), userId, digest(normalized));
  return Number(info.changes) === 1;
}

export function clearRecoveryCodes(userId: number) {
  db().prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(userId);
}

export function unusedRecoveryCodes(userId: number) {
  const row = db()
    .prepare("SELECT COUNT(*) AS c FROM recovery_codes WHERE user_id = ? AND used_at IS NULL")
    .get(userId) as { c: number };
  return row.c;
}
