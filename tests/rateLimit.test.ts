import test from "node:test";
import assert from "node:assert/strict";
import { allowRequest } from "../lib/rateLimit.ts";

test("allows exactly the configured number of requests", () => {
  const key = `test-${Math.random()}`;
  assert.equal(allowRequest(key, 2, 1000), true);
  assert.equal(allowRequest(key, 2, 1000), true);
  assert.equal(allowRequest(key, 2, 1000), false);
});

test("keys are isolated", () => {
  const a = `a-${Math.random()}`;
  const b = `b-${Math.random()}`;
  assert.equal(allowRequest(a, 1, 1000), true);
  assert.equal(allowRequest(b, 1, 1000), true);
});

test("the window resets", async () => {
  const key = `reset-${Math.random()}`;
  assert.equal(allowRequest(key, 1, 20), true);
  assert.equal(allowRequest(key, 1, 20), false);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(allowRequest(key, 1, 20), true);
});
