// P1 부적합 입력 고도화를 실 PostgreSQL·OIDC 모드 API로 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const API = process.env.QMS_API ?? "http://127.0.0.1:4070/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const STORE = process.env.DOCUMENT_STORAGE_DIR;
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}`)).json()).access_token);

async function call(user, method, path, { body, form, version, key } = {}) {
  const headers = { authorization: `Bearer ${await token(user)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = key ?? crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  const type = res.headers.get("content-type") ?? "";
  const payload = type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, body: payload, headers: res.headers };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const fileForm = (name, content, note) => { const form = new FormData(); form.append("file", new Blob([content]), name); if (note) form.append("note", note); return form; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const D1 = `SB-${run}`, D2 = `MP-${run}`, LOC = `U12-${run}`;
const ref = (id) => ({ sourceSystem: "MES", referenceType: "SERIAL", referenceId: `SN-${run}-${id}` });
let d1, ncr, attachment;

await step("카탈로그 등록 engineer만, 중복 409, 형식 400", async () => {
  d1 = ok(await call("qms.engineer", "POST", "defect-catalog", { body: { kind: "DEFECT", code: D1, name: "납땜 브리지", category: "SOLDER" } }), "d1");
  ok(await call("qms.engineer", "POST", "defect-catalog", { body: { kind: "DEFECT", code: D2, name: "부품 누락", category: "COMPONENT" } }), "d2");
  ok(await call("qms.engineer", "POST", "defect-catalog", { body: { kind: "LOCATION", code: LOC, name: "U12 IC" } }), "loc");
  assert.equal((await call("qms.engineer", "POST", "defect-catalog", { body: { kind: "DEFECT", code: D1, name: "x" } })).status, 409);
  assert.equal((await call("qms.inspector", "POST", "defect-catalog", { body: { kind: "DEFECT", code: `X-${run}`, name: "x" } })).status, 403);
  assert.equal((await call("qms.engineer", "POST", "defect-catalog", { body: { kind: "DEFECT", code: "lower case", name: "x" } })).status, 400);
  const list = ok(await call("qms.inspector", "GET", "defect-catalog?kind=DEFECT"), "list");
  assert.ok(list.some((i) => i.code === D1) && list.every((i) => i.kind === "DEFECT"));
});

await step("단건 NCR에 코드·위치·수량 저장, 모르는 코드 422", async () => {
  ncr = ok(await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: "SMT 리플로 후 브리지", affectedReference: ref("A"), defectCodes: [D1], defectLocation: LOC, quantity: "2" } }), "ncr");
  assert.deepEqual(ncr.defectCodes, [D1]);
  assert.equal(ncr.defectLocation, LOC);
  assert.equal(Number(ncr.quantity), 2);
  const bad = await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: "x", affectedReference: ref("B"), defectCodes: [D1, "UNKNOWN-CODE"] } });
  assert.equal(bad.status, 422);
  assert.match(bad.body.detail, /UNKNOWN-CODE/);
  // 보안 검토 L1·L4·L11. 음수 수량 400, 다른 회사(없는) 검사 Lot 422, 예약어 UNCODED 400.
  assert.equal((await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: "x", affectedReference: ref("B"), quantity: "-5" } })).status, 400);
  assert.equal((await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: "x", affectedReference: ref("B"), inspectionLotId: crypto.randomUUID() } })).status, 422);
  assert.equal((await call("qms.engineer", "POST", "defect-catalog", { body: { kind: "DEFECT", code: "UNCODED", name: "x" } })).status, 400);
});

await step("비활성 코드는 신규 NCR에 쓸 수 없고 기존 NCR은 유지, 버전 불일치 409", async () => {
  assert.equal((await call("qms.engineer", "PATCH", `defect-catalog/${d1.id}`, { body: { active: false }, version: d1.version + 3 })).status, 409);
  d1 = ok(await call("qms.engineer", "PATCH", `defect-catalog/${d1.id}`, { body: { active: false }, version: d1.version }), "deactivate");
  assert.equal(d1.active, false);
  assert.equal((await call("qms.engineer", "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MINOR", description: "x", affectedReference: ref("C"), defectCodes: [D1] } })).status, 422);
  assert.deepEqual(ok(await call("qms.viewer", "GET", `nonconformances/${ncr.id}`), "get").defectCodes, [D1]);
  assert.ok(!ok(await call("qms.engineer", "GET", "defect-catalog"), "active").some((i) => i.code === D1));
  assert.ok(ok(await call("qms.engineer", "GET", "defect-catalog?includeInactive=true"), "all").some((i) => i.code === D1));
  d1 = ok(await call("qms.engineer", "PATCH", `defect-catalog/${d1.id}`, { body: { active: true }, version: d1.version }), "reactivate");
});

await step("스캔 일괄 NCR: 3건 원자 생성, 중복·코드 오류 시 0건", async () => {
  const before = ok(await call("qms.engineer", "GET", "nonconformances"), "before").length;
  assert.equal((await call("qms.engineer", "POST", "nonconformances/bulk", { body: { sourceType: "PROCESS", severity: "MAJOR", description: "x", references: [ref("1"), ref("1")] } })).status, 422);
  assert.equal((await call("qms.engineer", "POST", "nonconformances/bulk", { body: { sourceType: "PROCESS", severity: "MAJOR", description: "x", defectCodes: ["NOPE"], references: [ref("1")] } })).status, 422);
  assert.equal((await call("qms.inspector", "POST", "nonconformances/bulk", { body: { sourceType: "PROCESS", severity: "MAJOR", description: "x", references: [ref("1")] } })).status, 403);
  assert.equal(ok(await call("qms.engineer", "GET", "nonconformances"), "mid").length, before);
  const batch = ok(await call("qms.engineer", "POST", "nonconformances/bulk", { body: { sourceType: "PROCESS", severity: "MAJOR", description: "AOI 부품 누락 3대", defectCodes: [D2], defectLocation: LOC, quantity: "1", references: [ref("1"), ref("2"), ref("3")] } }), "bulk");
  assert.equal(batch.count, 3);
  assert.deepEqual(batch.nonconformances.map((n) => n.affectedReference.referenceId), [ref("1"), ref("2"), ref("3")].map((r) => r.referenceId));
  assert.equal(ok(await call("qms.engineer", "GET", "nonconformances"), "after").length, before + 3);
});

await step("첨부: 검사원 업로드, 위장 파일 422, 한글 이름·SHA-256 보존, 같은 내용 멱등, viewer 열람 403", async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`AOI image ${run}`)]);
  assert.equal((await call("qms.inspector", "POST", `nonconformances/${ncr.id}/attachments`, { form: fileForm("photo.png", "not a png") })).status, 422);
  assert.equal((await call("qms.viewer", "POST", `nonconformances/${ncr.id}/attachments`, { form: fileForm("photo.png", png) })).status, 403);
  attachment = ok(await call("qms.inspector", "POST", `nonconformances/${ncr.id}/attachments`, { form: fileForm("AOI 사진_U12.png", png, "리플로 후 촬영") }), "attach");
  assert.equal(attachment.fileName, "AOI 사진_U12.png");
  assert.equal(attachment.note, "리플로 후 촬영");
  assert.equal(attachment.fileSha256, crypto.createHash("sha256").update(png).digest("hex"));
  assert.equal(attachment.storageKey, undefined);
  // 보안 검토 M4·L9. 같은 NCR에 같은 내용을 다시 올리면 새 키여도 기존 첨부를 돌려준다.
  assert.equal(ok(await call("qms.engineer", "POST", `nonconformances/${ncr.id}/attachments`, { form: fileForm("again.png", png) }), "re-attach").id, attachment.id);
  const list = ok(await call("qms.inspector", "GET", `nonconformances/${ncr.id}/attachments`), "list");
  assert.deepEqual(list.map((a) => a.id), [attachment.id]);
  // 보안 검토 M3. 조회 전용 역할은 증적 파일 목록·내려받기 불가.
  assert.equal((await call("qms.viewer", "GET", `nonconformances/${ncr.id}/attachments`)).status, 403);
  assert.equal((await call("qms.viewer", "GET", `ncr-attachments/${attachment.id}/file`)).status, 403);
  const file = await call("qms.engineer", "GET", `ncr-attachments/${attachment.id}/file`);
  assert.equal(file.status, 200);
  assert.ok(Buffer.compare(file.body, png) === 0);
  assert.equal(file.headers.get("x-content-sha256"), attachment.fileSha256);
  assert.equal(file.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal((await call("qms.engineer", "GET", `nonconformances/${crypto.randomUUID()}/attachments`)).status, 404);
});

if (STORE) {
  await step("저장 첨부 변조 시 내려받기 409", async () => {
    const dir = join(STORE, ncr.companyCode, "ncr", ncr.id);
    const [name] = (await readdir(dir)).filter((f) => f.endsWith(".bin"));
    await writeFile(join(dir, name), "tampered");
    assert.equal((await call("qms.engineer", "GET", `ncr-attachments/${attachment.id}/file`)).status, 409);
  });
}

await step("Pareto: 코드별 건수 내림차순·누적 100%, 라벨은 카탈로그 이름", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const pareto = ok(await call("qms.viewer", "GET", `nonconformance-analytics/pareto?from=${today}&to=${today}&groupBy=defectCode`), "pareto");
  const d2 = pareto.items.find((i) => i.key === D2);
  const d1Item = pareto.items.find((i) => i.key === D1);
  assert.equal(d2.count, 3);
  assert.equal(d2.label, "부품 누락");
  assert.equal(d1Item.count, 1);
  assert.ok(pareto.items.indexOf(d2) < pareto.items.indexOf(d1Item));
  assert.equal(pareto.items.at(-1).cumulativePercent, 100);
  const byLoc = ok(await call("qms.viewer", "GET", `nonconformance-analytics/pareto?from=${today}&to=${today}&groupBy=defectLocation`), "loc");
  assert.equal(byLoc.items.find((i) => i.key === LOC).count, 4);
  assert.equal((await call("qms.viewer", "GET", "nonconformance-analytics/pareto?groupBy=nope")).status, 400);
  assert.equal((await call("qms.viewer", "GET", "nonconformance-analytics/pareto?from=2026-11-05&to=2026-11-01")).status, 400);
});

await step("추세: 오늘 구간에 이번 실행 4건 이상, 빈 구간 0 채움", async () => {
  const trend = ok(await call("qms.viewer", "GET", "nonconformance-analytics/trend?bucket=day&from=" + new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10)), "trend");
  assert.ok(trend.points.length >= 7);
  assert.ok(trend.points.at(-1).count >= 4);
  assert.equal(trend.points.reduce((sum, p) => sum + p.count, 0), trend.total);
});

console.log(`\nDEFECT E2E PASS ${passed}`);
