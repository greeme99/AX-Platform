// ERP 채번 패턴 렌더링 순수 로직 검증 (07 §4). D-ERP-01 회귀 안전망.
import assert from "node:assert/strict";
import test from "node:test";
import { renderCodePattern } from "../dist/common/code-pattern.js";

test("SEQ zero-fills to width", () => {
  assert.equal(renderCodePattern("SO-{SEQ:6}", 42n), "SO-000042");
  assert.equal(renderCodePattern("{SEQ:4}", 7), "0007");
});

test("SEQ over width is not truncated", () => {
  assert.equal(renderCodePattern("{SEQ:3}", 123456n), "123456");
});

test("TYPE upper-cases, truncates and pads with X", () => {
  assert.equal(renderCodePattern("{TYPE:2}-{SEQ:4}", 3n, "pd"), "PD-0003");
  assert.equal(renderCodePattern("{TYPE:4}", 1n, "ab"), "ABXX"); // 부족분 X
  assert.equal(renderCodePattern("{TYPE:2}", 1n, "abcd"), "AB"); // 초과분 절단
});

test("missing typeToken pads entirely with X", () => {
  assert.equal(renderCodePattern("{TYPE:3}", 1n), "XXX");
});

test("bigint and number seq are equivalent", () => {
  assert.equal(renderCodePattern("{SEQ:5}", 88n), renderCodePattern("{SEQ:5}", 88));
});
