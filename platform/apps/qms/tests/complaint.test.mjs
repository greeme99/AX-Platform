// 8D 단계 기한·순서, 협력사 평가표 지표·등급·기간 규칙과 P6 배선을 검증한다(DEC-QMS-WEB-030).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { UnprocessableEntityException } from "@nestjs/common";
import { assertNextStage, currentOverdue, EIGHT_D, nextStage, scorecardRange, stageTimeline, supplierScore } from "../dist/complaint/complaint.policy.js";

const is422 = (e) => e instanceof UnprocessableEntityException;
const DAY = 86_400_000;
const received = new Date("2026-11-01T00:00:00.000Z");
const done = (at) => ({ summary: "s", completedAt: new Date(received.getTime() + at).toISOString(), completedBy: "u" });

test("8D timeline due dates follow the fixed stage days from receipt", () => {
  const t = stageTimeline(received, {}, received);
  assert.deepEqual(t.map((s) => s.stage), [...EIGHT_D]);
  const days = t.map((s) => (new Date(s.dueAt).getTime() - received.getTime()) / DAY);
  assert.deepEqual(days, [1, 1, 1, 1, 10, 15, 30, 45, 60]);
  assert.ok(t.every((s) => !s.overdue && s.completed === null));
});

test("overdue uses completion time for done stages and now for open ones", () => {
  const stages = { D0: done(DAY / 2), D1: done(2 * DAY) };
  const t = stageTimeline(received, stages, new Date(received.getTime() + 3 * DAY));
  assert.equal(t[0].overdue, false, "D0 done within 1 day");
  assert.equal(t[1].overdue, true, "D1 done late");
  assert.equal(t[2].overdue, true, "D2 open past due");
  assert.equal(t[4].overdue, false, "D4 not yet due");
  const cur = currentOverdue(received, stages, new Date(received.getTime() + 3 * DAY));
  assert.equal(cur.stage, "D2");
  assert.equal(cur.overdue, true);
});

test("stages complete in order exactly once", () => {
  assert.equal(nextStage({}), "D0");
  assert.doesNotThrow(() => assertNextStage({}, "D0"));
  assert.throws(() => assertNextStage({}, "D1"), (e) => is422(e) && /Complete D0 before D1/.test(e.message));
  assert.throws(() => assertNextStage({ D0: done(0) }, "D0"), (e) => is422(e) && /already completed/.test(e.message));
  const all = Object.fromEntries(EIGHT_D.map((s) => [s, done(0)]));
  assert.equal(nextStage(all), null);
  assert.throws(() => assertNextStage(all, "D8"), (e) => is422(e) && /All 8D stages/.test(e.message));
  assert.deepEqual(currentOverdue(received, all, new Date()), { stage: null, dueAt: null, overdue: false });
});

const base = { receivedQty: 10_000, nonconformingQty: 0, lotsInspected: 4, lotsRejected: 0, scarsIssued: 0, scarsOnTime: 0, scarsClosed: 0 };

test("supplier PPM, SCAR rates and grade thresholds", () => {
  assert.equal(supplierScore({ ...base, nonconformingQty: 5 }).ppm, 500);
  assert.equal(supplierScore({ ...base, nonconformingQty: 5 }).grade, "A", "500ppm boundary is A");
  assert.equal(supplierScore({ ...base, nonconformingQty: 6 }).grade, "B");
  assert.equal(supplierScore({ ...base, nonconformingQty: 50 }).grade, "B", "5000ppm boundary is B");
  assert.equal(supplierScore({ ...base, nonconformingQty: 51 }).grade, "C");
  const lowClosure = supplierScore({ ...base, scarsIssued: 10, scarsOnTime: 10, scarsClosed: 8 });
  assert.equal(lowClosure.scarClosureRate, 0.8);
  assert.equal(lowClosure.grade, "B", "closure below 90% keeps A out");
  const late = supplierScore({ ...base, scarsIssued: 3, scarsOnTime: 1, scarsClosed: 3 });
  assert.equal(late.scarOnTimeRate, 0.333);
  assert.equal(late.grade, "C", "on-time below 50% is C");
  const none = supplierScore({ ...base, receivedQty: 0, scarsIssued: 1 });
  assert.equal(none.ppm, null);
  assert.equal(none.grade, null, "no received quantity, no grade");
  assert.equal(supplierScore(base).scarOnTimeRate, null);
  const notDue = supplierScore({ ...base, scarsIssued: 2, scarsDue: 0, scarsOnTime: 0 });
  assert.equal(notDue.scarOnTimeRate, null, "SCARs not yet due are not judged");
  assert.equal(notDue.grade, "B", "not-yet-due SCARs do not push the grade to C");
  assert.equal(supplierScore({ ...base, scarsIssued: 4, scarsDue: 2, scarsOnTime: 1, scarsClosed: 4 }).scarOnTimeRate, 0.5);
});

test("scorecard period defaults to 90 days and is capped at 366", () => {
  const now = new Date("2026-12-01T00:00:00.000Z");
  const r = scorecardRange(undefined, undefined, now);
  assert.equal(r.end.getTime(), now.getTime());
  assert.equal((r.end.getTime() - r.start.getTime()) / DAY, 90);
  assert.throws(() => scorecardRange("2026-12-01T00:00:00Z", "2026-11-01T00:00:00Z", now), is422);
  assert.throws(() => scorecardRange("2025-01-01T00:00:00Z", "2026-12-01T00:00:00Z", now), is422);
  // 종료일 포함 366일 선택(to = 다음 날 0시, 폭 367일)은 허용, 368일 폭은 422.
  assert.doesNotThrow(() => scorecardRange("2025-12-01T00:00:00Z", "2026-12-03T00:00:00Z", now));
  assert.throws(() => scorecardRange("2025-12-01T00:00:00Z", "2026-12-04T00:00:00Z", now), is422);
  assert.doesNotThrow(() => scorecardRange("2025-12-01T00:00:00Z", "2026-12-01T00:00:00Z", now));
});

test("P6 routes and roles are wired", async () => {
  const root = new URL("../", import.meta.url);
  const controller = await readFile(new URL("src/complaint/complaint.controller.ts", root), "utf8");
  const app = await readFile(new URL("src/app.module.ts", root), "utf8");
  assert.equal([...controller.matchAll(/@(Get|Post)\("([^"]+)"\)/g)].length, 13); // 11 + SCAR 증빙 목록·내려받기(DEC-QMS-WEB-049-4)
  assert.match(controller, /@Post\("scars\/:id\/review"\) @RequireQmsRole\("qms:reviewer"\)/);
  assert.match(controller, /@Post\("scars\/:id\/response"\) @RequireQmsRole\("qms:engineer"\)/);
  assert.match(controller, /@Get\("scar-attachments\/:id\/file"\) @RequireQmsRole\(\.\.\.EVIDENCE_READERS\)/);
  assert.match(controller, /EVIDENCE_READERS = \["qms:engineer", "qms:inspector", "qms:reviewer", "qms:approver"\]/); // viewer 제외
  assert.match(app, /ComplaintController/);
  assert.match(app, /ComplaintService/);
});
