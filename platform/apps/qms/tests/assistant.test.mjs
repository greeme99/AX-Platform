// AI-assistant 정책(키워드·발췌 제한·인용 검증)과 codex 어댑터 인자·출력 파싱을 검증한다(P9, DEC-QMS-WEB-035).
import assert from "node:assert/strict";
import test from "node:test";
import { buildPrompt, extractKeywords, pickRecords, toExcerpt, verifyCitations } from "../dist/assistant/assistant.policy.js";
import { buildCodexArgs, createProvider, MockProvider, parseCodexJsonl } from "../dist/assistant/assistant.provider.js";

const rec = (type, key, extra = {}) => ({ type, id: `id-${key}`, key, title: `t-${key}`, status: "OPEN", text: "x", ...extra });

test("keywords: 2+ char tokens, lowercase, unique, max 8", () => {
  assert.deepEqual(extractKeywords("NCR 불량 a 불량, SMT-라인!"), ["ncr", "불량", "smt", "라인"]);
  assert.deepEqual(extractKeywords("? a"), []);
  assert.equal(extractKeywords("aa bb cc dd ee ff gg hh ii jj").length, 8);
});

test("excerpt keeps allowed fields only (no person ids), clips length", () => {
  const e = toExcerpt(rec("ACTION", "A1", { ownerId: "user-secret", createdBy: "u2", text: "가".repeat(900), title: "T\n\nx" }));
  assert.deepEqual(Object.keys(e).sort(), ["grade", "id", "ref", "status", "text", "title", "type"]);
  assert.equal(e.ref, "ACTION:A1");
  assert.equal(e.text.length, 500);
  assert.equal(e.title, "T x");
  assert.ok(!JSON.stringify(e).includes("user-secret"));
  assert.ok(!buildPrompt("q?", [e]).includes("user-secret"));
});

test("pickRecords: round robin, max 20", () => {
  const g1 = Array.from({ length: 30 }, (_, i) => rec("NCR", `n${i}`));
  const out = pickRecords([g1, [rec("CAPA", "c1")]]);
  assert.equal(out.length, 20);
  assert.equal(out[1].type, "CAPA");
});

test("citations: only sent refs kept, others dropped and removed from answer", () => {
  const sent = [toExcerpt(rec("NCR", "n1")), toExcerpt(rec("FINDING", "F-1"))];
  const r = verifyCitations("A [NCR:n1] B [NCR:n1] C [FINDING:F-1] D [NCR:fake] E [CAPA:zz]", sent);
  assert.deepEqual(r.citations.map((c) => c.ref), ["NCR:n1", "FINDING:F-1"]);
  assert.deepEqual(r.droppedCitations, ["NCR:fake", "CAPA:zz"]);
  assert.ok(!r.answer.includes("NCR:fake"));
});

test("mock provider cites first 2 records plus one fake ref", async () => {
  const records = [toExcerpt(rec("NCR", "a")), toExcerpt(rec("NCR", "b")), toExcerpt(rec("NCR", "c"))];
  const r = verifyCitations(await new MockProvider().answer({ prompt: "", records }), records);
  assert.deepEqual(r.citations.map((c) => c.ref), ["NCR:a", "NCR:b"]);
  assert.equal(r.droppedCitations.length, 1);
});

test("codex args: read-only sandbox, stdin prompt marker last, optional model", () => {
  const a = buildCodexArgs("/w", "/o.txt", "m1");
  assert.deepEqual(a.slice(0, 7), ["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config"]);
  assert.equal(a.at(-1), "-");
  assert.deepEqual(a.slice(a.indexOf("-m"), a.indexOf("-m") + 2), ["-m", "m1"]);
  assert.ok(!buildCodexArgs("/w", "/o.txt").includes("-m"));
});

test("codex jsonl: last agent_message text, ignores noise", () => {
  const out = ['{"type":"thread.started"}', "garbage", '{"type":"item.completed","item":{"type":"agent_message","text":"first"}}', '{"type":"item.completed","item":{"type":"agent_message","text":"final"}}'].join("\n");
  assert.equal(parseCodexJsonl(out), "final");
  assert.equal(parseCodexJsonl(""), "");
});

test("provider selection by env", () => {
  assert.equal(createProvider({}), null);
  assert.equal(createProvider({ ASSISTANT_PROVIDER: "codex" }), null);
  assert.equal(createProvider({ ASSISTANT_PROVIDER: "mock" }).name, "mock");
  const c = createProvider({ ASSISTANT_PROVIDER: "codex", CODEX_BIN: "x", ASSISTANT_MODEL: "m" });
  assert.equal(c.name, "codex");
  assert.equal(c.model, "m");
});

test("codex adapter runs fake binary: stdin prompt, -o file result, failure and timeout", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { CodexProvider } = await import("../dist/assistant/assistant.provider.js");
  const dir = mkdtempSync(path.join(tmpdir(), "fake-codex-"));
  const js = path.join(dir, "fake.mjs");
  writeFileSync(js, `import fs from "node:fs";
const a = process.argv.slice(2); let s = ""; process.stdin.on("data", d => s += d);
process.stdin.on("end", () => { const mode = s.trim();
  if (mode === "hang") return setInterval(() => {}, 1000);
  if (mode === "fail") process.exit(3);
  fs.writeFileSync(a[a.indexOf("-o") + 1], "echo:" + mode + ":" + (a.includes("-C") && fs.readdirSync(a[a.indexOf("-C") + 1]).length)); });`);
  const bin = process.execPath;
  class Fake extends CodexProvider {}
  // 래퍼 스크립트가 node로 가짜 codex(fake.mjs)를 실행한다.
  const wrapper = process.platform === "win32" ? path.join(dir, "bin.cmd") : path.join(dir, "bin.sh");
  writeFileSync(wrapper, process.platform === "win32" ? `@"${bin}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${bin}" "${js}" "$@"\n`, { mode: 0o755 });
  if (process.platform === "win32") return; // ponytail: Windows .cmd는 shell:false 불가, 실행 테스트는 POSIX에서만(인자·파싱은 위 테스트로 커버)
  assert.equal(await new Fake(wrapper, undefined, 5000).answer({ prompt: "hello", records: [] }), "echo:hello:0");
  await assert.rejects(new Fake(wrapper, undefined, 5000).answer({ prompt: "fail", records: [] }), /exit 3/);
  await assert.rejects(new Fake(wrapper, undefined, 500).answer({ prompt: "hang", records: [] }), /timeout/);
});
