// 불량 코드 검증·일괄 대상 검증·첨부 저장 키·Pareto·추세 집계와 P1 계약 반영을 검증한다.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { BadRequestException, UnprocessableEntityException } from "@nestjs/common";
import { analyticsRange, assertBulkReferences, assertCatalogCodes, attachmentStorageKey, bucketKey, paretoOf, QUANTITY, trendOf } from "../dist/defect/defect.policy.js";

const status = (error, code) => (e) => e instanceof error && e.getStatus() === code;
const catalog = [{ kind: "DEFECT", code: "SOLDER_BRIDGE" }, { kind: "DEFECT", code: "MISSING_PART" }, { kind: "LOCATION", code: "U12" }];
const row = (codes, extra = {}) => ({ defectCodes: codes, defectLocation: null, sourceType: "PROCESS", severity: "MAJOR", quantity: "1", createdAt: new Date("2026-11-02T01:00:00Z"), ...extra });

test("NCR codes must exist in the active catalog and must not repeat", () => {
  assert.doesNotThrow(() => assertCatalogCodes({ defectCodes: ["SOLDER_BRIDGE"], defectLocation: "U12" }, catalog));
  assert.throws(() => assertCatalogCodes({ defectCodes: ["SOLDER_BRIDGE", "NOPE"] }, catalog), (e) => status(UnprocessableEntityException, 422)(e) && /NOPE/.test(e.message));
  assert.throws(() => assertCatalogCodes({ defectLocation: "SOLDER_BRIDGE" }, catalog), status(UnprocessableEntityException, 422));
  assert.throws(() => assertCatalogCodes({ defectCodes: ["SOLDER_BRIDGE", "SOLDER_BRIDGE"] }, catalog), status(UnprocessableEntityException, 422));
});

test("bulk NCR rejects empty, oversized and duplicate scan lists", () => {
  const ref = (id) => ({ sourceSystem: "MES", referenceType: "SERIAL", referenceId: id });
  assert.doesNotThrow(() => assertBulkReferences([ref("S1"), ref("S2")]));
  assert.throws(() => assertBulkReferences([]), status(UnprocessableEntityException, 422));
  assert.throws(() => assertBulkReferences(Array.from({ length: 201 }, (_, i) => ref(`S${i}`))), status(UnprocessableEntityException, 422));
  assert.throws(() => assertBulkReferences([ref("S1"), ref("S1")]), status(UnprocessableEntityException, 422));
});

test("attachment storage key is content addressed and rejects unsafe parts", () => {
  const sha = "a".repeat(64);
  assert.equal(attachmentStorageKey("AXC", "01a1a992-293a-73cb-ae38-ef46b419492b", sha), `AXC/ncr/01a1a992-293a-73cb-ae38-ef46b419492b/${sha}.bin`);
  assert.throws(() => attachmentStorageKey("../x", "01a1a992-293a-73cb-ae38-ef46b419492b", sha), status(UnprocessableEntityException, 422));
  assert.throws(() => attachmentStorageKey("AXC", "../../etc", sha), status(UnprocessableEntityException, 422));
});

test("Pareto counts each defect code, sorts descending and accumulates percent", () => {
  const items = paretoOf([row(["SOLDER_BRIDGE"]), row(["SOLDER_BRIDGE", "MISSING_PART"], { quantity: "3" }), row(["SOLDER_BRIDGE"]), row([])], "defectCode", { SOLDER_BRIDGE: "납땜 브리지" });
  assert.deepEqual(items.map((i) => [i.key, i.count]), [["SOLDER_BRIDGE", 3], ["MISSING_PART", 1], ["UNCODED", 1]]);
  assert.equal(items[0].label, "납땜 브리지");
  assert.equal(items[0].quantity, 5);
  assert.equal(items[0].percent, 60);
  assert.equal(items.at(-1).cumulativePercent, 100);
  assert.equal(items.at(-1).label, "미분류");
  assert.deepEqual(paretoOf([row([], { severity: "MINOR" }), row([])], "severity").map((i) => i.key), ["MAJOR", "MINOR"]);
});

test("trend buckets use Asia/Seoul dates, Monday weeks and fill empty buckets", () => {
  // 2026-11-01T16:00Z는 서울 기준 11-02(월).
  assert.equal(bucketKey(new Date("2026-11-01T16:00:00Z"), "day"), "2026-11-02");
  assert.equal(bucketKey(new Date("2026-11-05T03:00:00Z"), "week"), "2026-11-02");
  assert.equal(bucketKey(new Date("2026-11-05T03:00:00Z"), "month"), "2026-11");
  const points = trendOf([row([]), row([], { severity: "CRITICAL", createdAt: new Date("2026-11-04T01:00:00Z") })], "day", new Date("2026-11-01T00:00:00Z"), new Date("2026-11-04T05:00:00Z"));
  assert.deepEqual(points.map((p) => [p.bucket, p.count]), [["2026-11-01", 0], ["2026-11-02", 1], ["2026-11-03", 0], ["2026-11-04", 1]]);
  assert.deepEqual(points[3].bySeverity, { CRITICAL: 1 });
});

test("analytics range defaults to 90 days and rejects inverted or too long ranges", () => {
  const now = new Date("2026-11-05T00:00:00Z");
  const { start, end } = analyticsRange(undefined, undefined, now);
  assert.equal((end - start) / 86_400_000, 90);
  assert.equal(analyticsRange("2026-11-01", "2026-11-01").end.toISOString(), "2026-11-01T23:59:59.999Z");
  assert.throws(() => analyticsRange("2026-11-05", "2026-11-01"), status(BadRequestException, 400));
  assert.throws(() => analyticsRange("2023-01-01", "2026-11-01"), status(BadRequestException, 400));
});

test("P1 routes are wired with the approved roles", async () => {
  const controller = await readFile(new URL("../src/defect/defect.controller.ts", import.meta.url), "utf8");
  assert.equal([...controller.matchAll(/@(Get|Post|Patch)\("/g)].length, 9);
  for (const [op, roles] of [["createCatalog", '"qms:engineer"'], ["updateCatalog", '"qms:engineer"'], ["bulk", '"qms:engineer"'], ["attach", '"qms:engineer", "qms:inspector"']]) {
    assert.match(controller, new RegExp(`RequireQmsRole\\(${roles}\\)[^\\n]*\\n?\\s*${op}\\(`), op);
  }
  const api = await readFile(new URL("../../../../../AX-QMS/domains/core/contracts/openapi.yaml", import.meta.url), "utf8");
  for (const id of ["listDefectCatalog", "createDefectCatalogItem", "updateDefectCatalogItem", "bulkCreateNonconformances", "listNcrAttachments", "uploadNcrAttachment", "downloadNcrAttachment", "getNonconformancePareto", "getNonconformanceTrend"]) assert.match(api, new RegExp(`operationId: ${id}\\b`), id);
});

test("NCR quantity accepts non-negative Decimal(18,6) only (security review L1)", () => {
  for (const ok of ["0", "3", "12.5", "999999999999.123456"]) assert.match(ok, QUANTITY, ok);
  for (const bad of ["-5", "+5", "1e3", "1.1234567", "1234567890123", ""]) assert.doesNotMatch(bad, QUANTITY, bad);
});
