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

import { assertDisclosable } from "../dist/customer/customer.policy.js";
const sum = { problem: "p", containment: "c", rootCause: "r", correctiveAction: "a", preparedBy: "u1", preparedAt: "2026-12-11T00:00:00Z" };
test("disclosure needs a summary, a different approver and no earlier disclosure", () => {
  assert.throws(() => assertDisclosable(null, null, "u2"), /summary must be saved/);
  assert.throws(() => assertDisclosable(sum, null, "u1"), /preparer/);
  assert.throws(() => assertDisclosable(sum, new Date(), "u2"), /already disclosed/);
  assert.equal(assertDisclosable(sum, null, "u2"), sum);
});

import { decideConfirmation } from "../dist/customer/customer.policy.js";
test("closure confirmation reopens on reject or satisfaction <= 2 and then needs a comment", () => {
  assert.deepEqual(decideConfirmation("ACCEPT", 3, undefined), { reopen: false });
  assert.deepEqual(decideConfirmation("ACCEPT", 5, "ok"), { reopen: false });
  assert.deepEqual(decideConfirmation("ACCEPT", 2, "bad"), { reopen: true });
  assert.deepEqual(decideConfirmation("REJECT", 4, "again"), { reopen: true });
  assert.throws(() => decideConfirmation("REJECT", 4, " "), /comment is required/);
  assert.throws(() => decideConfirmation("ACCEPT", 1, undefined), /comment is required/);
});

import { slaMilestones } from "../dist/customer/customer.policy.js";
test("SLA milestones: due soon within 24h, overdue after, done stages are skipped", () => {
  const received = new Date("2026-12-01T00:00:00Z"); // MINOR: respond 3d, contain 7d, report 30d
  const c = (stages, closed = false) => ({ receivedAt: received, severity: "MINOR", stages, closed });
  assert.deepEqual(slaMilestones(c({}), DEFAULT_SLA, new Date("2026-12-01T12:00:00Z")), []);
  assert.deepEqual(slaMilestones(c({}), DEFAULT_SLA, new Date("2026-12-03T06:00:00Z")).map((m) => [m.milestone, m.state]), [["RESPOND", "DUE_SOON"]]);
  assert.deepEqual(slaMilestones(c({}), DEFAULT_SLA, new Date("2026-12-08T00:00:00Z")).map((m) => [m.milestone, m.state]), [["RESPOND", "OVERDUE"], ["CONTAIN", "OVERDUE"]]);
  assert.deepEqual(slaMilestones(c({ D0: {}, D3: {} }), DEFAULT_SLA, new Date("2026-12-08T00:00:00Z")), []);
  assert.deepEqual(slaMilestones(c({ D0: {} }), DEFAULT_SLA, new Date("2026-12-31T00:00:00Z")).map((m) => [m.milestone, m.state]), [["CONTAIN", "OVERDUE"], ["REPORT", "OVERDUE"]]);
});
