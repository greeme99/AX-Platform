// 고객 마스터 SLA 규칙(DEC-QMS-WEB-050-1).
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SLA, parseSla, slaDue } from "../dist/customer/customer.policy.js";

const ok = () => structuredClone(DEFAULT_SLA);
test("default SLA is valid and parseSla returns a copy limited to known fields", () => {
  const input = ok(); input.MAJOR.extra = 1;
  const out = parseSla(input);
  assert.deepEqual(out, DEFAULT_SLA);
  assert.equal(out.MAJOR.extra, undefined);
});
test("rejects missing severity, non-integer, out-of-range and misordered days", () => {
  assert.throws(() => parseSla(undefined), /required/);
  const missing = ok(); delete missing.CRITICAL;
  assert.throws(() => parseSla(missing), /CRITICAL/);
  const frac = ok(); frac.MINOR.respondDays = 1.5;
  assert.throws(() => parseSla(frac), /integers/);
  const zero = ok(); zero.MINOR.respondDays = 0;
  assert.throws(() => parseSla(zero), /integers/);
  const big = ok(); big.MINOR.reportDays = 366;
  assert.throws(() => parseSla(big), /integers/);
  const order = ok(); order.MAJOR.containDays = 1; order.MAJOR.respondDays = 2;
  assert.throws(() => parseSla(order), /respond <= contain <= report/);
  const str = ok(); str.MAJOR.reportDays = "20";
  assert.throws(() => parseSla(str), /integers/);
});
test("slaDue adds calendar days", () => {
  assert.equal(slaDue(new Date("2026-12-01T00:00:00Z"), 3).toISOString(), "2026-12-04T00:00:00.000Z");
});
