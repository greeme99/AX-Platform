// AI 초안·해석 정책(마스킹·카탈로그 검증·수치 표시)과 Mock 분기를 검증한다(DEC-QMS-WEB-047).
import assert from "node:assert/strict";
import test from "node:test";
import { buildDraftPrompt, buildInsightPrompt, maskText, parseCodeSuggestions, toExcerpt, unverifiedNumbers, verifyCitations } from "../dist/assistant/assistant.policy.js";
import { MockProvider } from "../dist/assistant/assistant.provider.js";

const catalog = [{ code: "D-SOLDER", name: "납땜 불량" }, { code: "D-SCRATCH", name: "스크래치" }];

test("mask: URL, email, long digit runs, given codes (case-insensitive, regex-safe)", () => {
  const out = maskText("see https://x.example/a?b=1 mail kim@corp.co.kr tel 010-1234-5678 cust ACME.1 acme.1", ["ACME.1", "x"]);
  assert.ok(!out.includes("https://") && !out.includes("kim@") && !out.includes("5678"));
  assert.equal(out.match(/\[MASKED\]/g)?.length, 2); // 1자 코드 "x"는 무시
  assert.equal(maskText("lot 12345 ok"), "lot 12345 ok"); // 짧은 숫자는 유지
  const ex = toExcerpt({ type: "COMPLAINT", id: "i", key: "C-1", title: "ACME 불만", text: "고객 acme 요청", mask: ["ACME"] });
  assert.ok(!/acme/i.test(ex.title + ex.text));
});

test("draft prompt: task header, catalog only for NCR_CODE, masked situation", () => {
  const p = buildDraftPrompt("NCR_CODE", "납땜 들뜸 a@b.com", [], catalog);
  assert.ok(p.startsWith("<task:NCR_CODE>"));
  assert.ok(p.includes("<catalog>\nD-SOLDER|납땜 불량\nD-SCRATCH|스크래치\n</catalog>"));
  assert.ok(p.includes("[EMAIL]") && !p.includes("a@b.com"));
  assert.ok(!buildDraftPrompt("CAPA_8D", "상황 설명", [], catalog).includes("<catalog>\n"));
});

test("code suggestions: only catalog codes, max 3, dedupe, garbage tolerated", () => {
  const raw = 'x [{"code":"D-SOLDER","reason":"r1"},{"code":"ZZ","reason":"r"},{"code":"D-SOLDER"},{"code":"D-SCRATCH","reason":"r2"}] y';
  const { suggestions, dropped } = parseCodeSuggestions(raw, catalog);
  assert.deepEqual(suggestions.map((s) => s.code), ["D-SOLDER", "D-SCRATCH"]);
  assert.equal(suggestions[0].name, "납땜 불량");
  assert.deepEqual(dropped, ["ZZ"]);
  assert.deepEqual(parseCodeSuggestions("not json", catalog), { suggestions: [], dropped: [] });
});

test("citations cover new record types", () => {
  const sent = [toExcerpt({ type: "PPAP", id: "p1", key: "PPAP-1", title: "t" })];
  const r = verifyCitations("근거 [PPAP:PPAP-1] [APQP:NOPE]", sent);
  assert.deepEqual(r.citations.map((c) => c.ref), ["PPAP:PPAP-1"]);
  assert.deepEqual(r.droppedCitations, ["APQP:NOPE"]);
});

test("unverified numbers: 2+ digits absent from facts, normalized", () => {
  const facts = "CL 10.50, UCL 1,200 신호 3건";
  assert.deepEqual(unverifiedNumbers("CL 10.5 UCL 1200 신호 3 그리고 77 [NCR:123456]", facts), ["77"]);
  assert.ok(buildInsightPrompt("SPC", facts).includes(`<facts>\n${facts}\n</facts>`));
});

test("mock provider: branches by task, fails on __FAIL__", async () => {
  const m = new MockProvider();
  const code = JSON.parse(await m.answer({ prompt: buildDraftPrompt("NCR_CODE", "상황", [], catalog), records: [] }));
  assert.deepEqual(code.map((c) => c.code), ["D-SOLDER", "ZZ-NOT-IN-CATALOG"]);
  const ins = await m.answer({ prompt: buildInsightPrompt("COPQ", "합계 4200"), records: [] });
  assert.deepEqual(unverifiedNumbers(ins, "합계 4200"), ["987654"]);
  await assert.rejects(m.answer({ prompt: buildDraftPrompt("CAPA_8D", "__FAIL__ 상황", []), records: [] }));
});
