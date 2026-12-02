import test from "node:test";
import assert from "node:assert/strict";

import { canonicalizePhone } from "./api";

// Must agree with apps/agent/src/services/phone-number.test.ts: the two apps write to the same
// Contact table, so a dashboard-typed number and the line's caller id have to collide.
test("canonicalizePhone stores one form for a dashboard-typed and a dialled number", () => {
  assert.equal(canonicalizePhone("09760255475"), "+639760255475");
  assert.equal(canonicalizePhone("+639760255475"), "+639760255475");
  assert.equal(canonicalizePhone("0976 025 5475"), "+639760255475");
  assert.equal(canonicalizePhone("639760255475"), "+639760255475");
});

test("canonicalizePhone leaves short codes and foreign numbers alone", () => {
  assert.equal(canonicalizePhone("100"), "100");
  assert.equal(canonicalizePhone("+15551234567"), "+15551234567");
  assert.equal(canonicalizePhone(""), "");
});
