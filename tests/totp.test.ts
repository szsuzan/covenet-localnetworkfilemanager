import test from "node:test";
import assert from "node:assert/strict";
import { matchTotpStep, verifyTotp } from "../lib/totp.ts";

// RFC 6238 SHA-1 test secret (base32 of "12345678901234567890").
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

test("accepts the RFC 6238 counter-1 code", () => {
  assert.equal(matchTotpStep(SECRET, "287082", 0, 30_000), 1);
  assert.equal(verifyTotp(SECRET, "287082", 0), false); // sanity: wrong current time
});

test("rejects malformed and unrelated codes", () => {
  assert.equal(matchTotpStep(SECRET, "12345", 1, 30_000), null);
  assert.equal(matchTotpStep(SECRET, "abcdef", 1, 30_000), null);
  assert.equal(matchTotpStep(SECRET, "000000", 0, 30_000), null);
});

test("accepts one step of clock drift", () => {
  assert.equal(matchTotpStep(SECRET, "287082", 1, 60_000), 1);
});
