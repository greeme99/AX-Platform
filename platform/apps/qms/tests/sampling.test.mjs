// KS Q ISO 2859-1 샘플 문자·1회 샘플링 계획·전환 규칙·검사 주기와 P3 계약 반영을 표준 기준값으로 검증한다(DEC-QMS-WEB-017·025).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { UnprocessableEntityException } from "@nestjs/common";
import { acOneStepTighter, assertSamplingConfig, codeLetter, INITIAL_STATE, manualTransition, nextState, samplingPlan, schedule } from "../dist/sampling/sampling.policy.js";
import { countNonconforming } from "../dist/quality/quality.policy.js";

const is422 = (e) => e instanceof UnprocessableEntityException;
const plan = (lot, aql, severity = "NORMAL", level = "II") => samplingPlan(lot, level, aql, severity);
const brief = (p) => [p.planLetter, p.sampleSize, p.ac, p.re];

test("table 1 sample size code letters by lot size and inspection level", () => {
  assert.equal(codeLetter(2, "II"), "A");
  assert.equal(codeLetter(8, "II"), "A");
  assert.equal(codeLetter(9, "II"), "B");
  assert.equal(codeLetter(50, "II"), "D");
  assert.equal(codeLetter(1000, "II"), "J");
  assert.equal(codeLetter(3201, "II"), "L");
  assert.equal(codeLetter(500001, "II"), "Q");
  assert.equal(codeLetter(100, "I"), "D");
  assert.equal(codeLetter(100, "III"), "G");
  assert.equal(codeLetter(1000, "S4"), "F");
  assert.equal(codeLetter(1000, "S1"), "C");
  assert.throws(() => codeLetter(0, "II"), is422);
  assert.throws(() => codeLetter(1.5, "II"), is422);
});

test("table 2-A normal single sampling matches the published plans", () => {
  assert.deepEqual(brief(plan(1000, "1.0")), ["J", 80, 2, 3]);
  assert.deepEqual(brief(plan(1000, "2.5")), ["J", 80, 5, 6]);
  assert.deepEqual(brief(plan(1000, "0.65")), ["J", 80, 1, 2]);
  assert.deepEqual(brief(plan(2000, "1.0")), ["K", 125, 3, 4]);
  assert.deepEqual(brief(plan(5000, "0.65")), ["L", 200, 3, 4]);
  assert.deepEqual(brief(plan(400, "4.0")), ["H", 50, 5, 6]);
  // 화살표: ↓ 첫 계획(lot 50 · AQL 1.0 → n=13 Ac 0), ↑ 첫 계획(lot 50 · AQL 2.5 → n=5 Ac 0), ↓ 후 Ac 1(lot 50 · AQL 4.0 → n=13 1/2)
  assert.deepEqual(brief(plan(50, "1.0")), ["E", 13, 0, 1]);
  assert.deepEqual(brief(plan(50, "2.5")), ["C", 5, 0, 1]);
  assert.deepEqual(brief(plan(50, "4.0")), ["E", 13, 1, 2]);
  // AQL 10 열은 n=125 21/22가 마지막 계획(그 아래 문자는 ↑)
  assert.deepEqual(brief(plan(100000, "10")), ["K", 125, 21, 22]);
  assert.deepEqual(brief(samplingPlan(1_000_000, "III", "0.65", "NORMAL")), ["R", 2000, 21, 22]);
  assert.deepEqual(brief(samplingPlan(1_000_000, "III", "1.0", "NORMAL")), ["Q", 1250, 21, 22]);
});

test("sample size at or above the lot size means 100% inspection", () => {
  const all = plan(1000, "0.010");
  assert.deepEqual([all.planLetter, all.sampleSize, all.ac, all.fullInspection], ["Q", 1000, 0, true]);
  assert.equal(plan(1000, "1.0").fullInspection, false);
});

test("tightened and reduced plans keep the code letter and change n or Ac", () => {
  assert.deepEqual(brief(plan(1000, "1.0", "TIGHTENED")), ["J", 80, 1, 2]);
  assert.deepEqual(brief(plan(2000, "1.0", "TIGHTENED")), ["K", 125, 2, 3]);
  assert.deepEqual(brief(plan(1000, "2.5", "TIGHTENED")), ["J", 80, 3, 4]);
  const reduced = plan(1000, "4.0", "REDUCED");
  assert.deepEqual(brief(reduced), ["J", 32, 3, 4]);
  for (const aql of ["0.65", "1.0", "2.5"]) assert.ok(plan(1000, aql, "TIGHTENED").ac <= plan(1000, aql).ac, `tightened Ac ≤ normal Ac at ${aql}`);
  assert.ok(plan(5000, "1.0", "REDUCED").sampleSize < plan(5000, "1.0").sampleSize);
});

test("config validation rejects unknown level and AQL outside 0.010~10", () => {
  assert.doesNotThrow(() => assertSamplingConfig({ scheme: "ISO2859_1", level: "II", aql: "1.0" }));
  assert.doesNotThrow(() => assertSamplingConfig(undefined));
  assert.throws(() => assertSamplingConfig({ scheme: "ISO2859_1", level: "II", aql: "15" }), is422);
  assert.throws(() => assertSamplingConfig({ scheme: "ISO2859_1", level: "IV", aql: "1.0" }), is422);
  assert.throws(() => assertSamplingConfig({ scheme: "Z14", level: "II", aql: "1.0" }), is422);
});

const run = (state, outcomes) => outcomes.reduce((s, o) => nextState(s, o), state);
const ok0 = { accepted: true, ac: 0, nonconforming: 0, acOneStepTighter: null };
const ng0 = { accepted: false, ac: 0, nonconforming: 1, acOneStepTighter: null };

test("normal → tightened when 2 of 5 or fewer consecutive lots are not accepted", () => {
  assert.equal(run(INITIAL_STATE, [ok0, ng0, ok0, ok0, ng0]).severity, "TIGHTENED");
  assert.equal(run(INITIAL_STATE, [ng0, ok0, ok0, ok0, ok0, ng0]).severity, "NORMAL", "rejections 6 lots apart do not switch");
  assert.equal(run(INITIAL_STATE, [ng0, ng0]).severity, "TIGHTENED");
});

test("tightened → normal after 5 consecutive acceptances, discontinued after 5 cumulative rejections", () => {
  const tightened = { ...INITIAL_STATE, severity: "TIGHTENED" };
  assert.equal(run(tightened, [ok0, ok0, ok0, ok0]).severity, "TIGHTENED");
  assert.equal(run(tightened, [ok0, ok0, ok0, ok0, ok0]).severity, "NORMAL");
  assert.equal(run(tightened, [ok0, ok0, ng0, ok0, ok0, ok0, ok0]).severity, "TIGHTENED", "a rejection restarts the count");
  const stopped = run(tightened, [ng0, ok0, ng0, ok0, ng0, ng0, ok0, ng0]);
  assert.equal(stopped.severity, "DISCONTINUED");
  assert.equal(nextState(stopped, ok0), stopped, "discontinued ignores further lots");
  assert.equal(manualTransition(stopped, "TIGHTENED").severity, "TIGHTENED");
  assert.throws(() => manualTransition(stopped, "NORMAL"), is422);
});

test("switching score: +2 for Ac 0/1 acceptance, +3 only if accepted at one AQL step tighter, reset otherwise", () => {
  assert.equal(run(INITIAL_STATE, Array(15).fill(ok0)).switchingScore, 30);
  const ac2 = (nonconforming) => ({ accepted: nonconforming <= 2, ac: 2, nonconforming, acOneStepTighter: 1 });
  assert.equal(run(INITIAL_STATE, [ac2(0), ac2(1), ac2(0)]).switchingScore, 9);
  assert.equal(run(INITIAL_STATE, [ac2(0), ac2(1), ac2(2)]).switchingScore, 0, "accepted but not at the tighter AQL");
  assert.equal(run(INITIAL_STATE, [ok0, ok0, ng0]).switchingScore, 0);
  assert.equal(acOneStepTighter(plan(1000, "1.0")), 1);
  assert.equal(acOneStepTighter(plan(1000, "0.010")), null);
});

test("normal → reduced requires score ≥ 30 and a manual decision; reduced → normal on one rejection", () => {
  assert.throws(() => manualTransition(run(INITIAL_STATE, Array(14).fill(ok0)), "REDUCED"), is422);
  const reduced = manualTransition(run(INITIAL_STATE, Array(15).fill(ok0)), "REDUCED");
  assert.equal(reduced.severity, "REDUCED");
  assert.equal(nextState(reduced, ok0).severity, "REDUCED");
  assert.equal(nextState(reduced, ng0).severity, "NORMAL");
  assert.equal(manualTransition(reduced, "NORMAL").severity, "NORMAL");
  assert.throws(() => manualTransition(INITIAL_STATE, "TIGHTENED"), is422, "tightening is automatic only");
});

test("inspection schedule by elapsed minutes and produced units", () => {
  const last = new Date("2026-11-05T08:00:00Z");
  const at = (h, m) => new Date(`2026-11-05T${h}:${m}:00Z`);
  assert.equal(schedule({ everyMinutes: 120 }, last, at("09", "59")).due, false);
  const due = schedule({ everyMinutes: 120 }, last, at("10", "00"));
  assert.equal(due.due, true);
  assert.equal(due.nextDueAt.toISOString(), "2026-11-05T10:00:00.000Z");
  assert.equal(schedule({ everyMinutes: 120 }, null, at("10", "00")).due, true, "never inspected");
  assert.deepEqual([schedule({ everyUnits: 500 }, last, at("09", "00"), 499).due, schedule({ everyUnits: 500 }, last, at("09", "00"), 499).unitsRemaining], [false, 1]);
  assert.equal(schedule({ everyUnits: 500, everyMinutes: 240 }, last, at("09", "00"), 500).dueByUnits, true);
});

test("nonconforming count excludes corrected originals and counts every out-of-spec measurement", () => {
  const characteristics = [{ code: "DIM", required: true, valueType: "NUMERIC", lowerSpecLimit: "9", upperSpecLimit: "11" }, { code: "VIS", required: false, valueType: "BOOLEAN" }];
  const m = [
    { id: "1", characteristicCode: "DIM", numericValue: "12" },
    { id: "2", characteristicCode: "DIM", numericValue: "10", correctsMeasurementId: "1" },
    { id: "3", characteristicCode: "DIM", numericValue: "8" },
    { id: "4", characteristicCode: "VIS", booleanValue: false },
    { id: "5", characteristicCode: "VIS", booleanValue: true },
  ];
  assert.equal(countNonconforming(characteristics, m), 2);
});

test("P3 routes and contract operations are wired", async () => {
  const controller = await readFile(new URL("../src/sampling/sampling.controller.ts", import.meta.url), "utf8");
  assert.equal([...controller.matchAll(/@(Get|Post)\("/g)].length, 4);
  assert.match(controller, /RequireQmsRole\("qms:engineer"\) transition\(/);
  const quality = await readFile(new URL("../src/quality/quality.service.ts", import.meta.url), "utf8");
  assert.match(quality, /this\.sampling\.planFor\(/);
  assert.match(quality, /this\.sampling\.recordOutcome\(tx,/);
  const api = await readFile(new URL("../../../../../AX-QMS/domains/core/contracts/openapi.yaml", import.meta.url), "utf8");
  for (const id of ["previewSamplingPlan", "getSamplingSchedule", "listSamplingStates", "transitionSamplingState"]) assert.match(api, new RegExp(`operationId: ${id}\\b`), id);
});
