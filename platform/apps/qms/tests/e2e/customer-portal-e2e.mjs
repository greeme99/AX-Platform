// 고객 포털 불만 접수·첨부(DEC-QMS-WEB-050-2)를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const internal = {};
const internalToken = async (user) => (internal[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
const portalToken = async (params) => (await (await fetch(`${IDP}/__portal-token?${new URLSearchParams(params)}`)).json()).access_token;
async function send(token, method, path, { body, version, form, key } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = key ?? crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, headers: res.headers, body: type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
const call = async (user, ...rest) => send(await internalToken(user), ...rest);
const as = (customer) => async (...rest) => send(await portalToken({ customer }), ...rest);
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${r.body?.toString?.().slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const A = `CA${run}`, B = `CB${run}`, OFF = `CO${run}`, GHOST = `CG${run}`;
const pa = as(A), pb = as(B);
const file = (name, bytes, type = "application/octet-stream") => { const f = new FormData(); f.append("file", new Blob([bytes], { type }), name); return f; };
const pdf = (tag) => Buffer.from(`%PDF-1.4\n% ${tag}\n%%EOF\n`);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`png-${run}`)]);
const intake = { customerReference: "RMA-77", lotNo: "LOT-9", quantity: "12", description: "납품 제품 외관 불량", severity: "MAJOR" };
let ca, ia, ib;

await step("준비: 고객 A·B(포털 사용), OFF(포털 미사용)", async () => {
  for (const code of [A, B]) ok(await call("qms.engineer", "POST", "customers", { body: { code, name: `고객 ${code}`, contactEmail: "c@example.com", portalEnabled: true } }), code);
  ok(await call("qms.engineer", "POST", "customers", { body: { code: OFF, name: "포털 꺼짐", contactEmail: "c@example.com" } }), OFF);
});

await step("접근 통제: 협력사 토큰·내부 토큰·무토큰은 401/403, 미등록 404, 포털 미사용 403", async () => {
  await expect(401, send(undefined, "GET", "customer-portal/complaints"), "no token");
  await expect(401, send(await internalToken("qms.engineer"), "GET", "customer-portal/complaints"), "internal token");
  await expect(403, send(await portalToken({ supplier: "SX1" }), "GET", "customer-portal/complaints"), "supplier token");
  await expect(404, as(GHOST)("GET", "customer-portal/complaints"), "unregistered");
  await expect(403, as(OFF)("GET", "customer-portal/complaints"), "portal off");
  await expect(401, call("qms.engineer", "GET", "customer-portal/customer"), "internal on portal route");
  await expect(401, send(await portalToken({ customer: A }), "GET", "complaints"), "portal on internal route");
  const me = ok(await pa("GET", "customer-portal/customer"), "profile");
  assert.equal(me.code, A); assert.ok(me.sla.MAJOR && !("id" in me) && !("createdBy" in me));
});

await step("접수: 서버가 번호·시각·고객 코드를 정하고, 요청의 customerCode·complaintNo는 거부", async () => {
  ca = ok(await pa("POST", "customer-portal/complaints", { body: intake }), "create");
  assert.match(ca.complaintNo, /^PC-\d{6}-[0-9A-F]{8}$/); assert.equal(ca.status, "OPEN"); assert.equal(ca.severity, "MAJOR");
  for (const k of ["customerCode", "createdBy", "companyCode", "nonconformanceId", "stages", "channel"]) assert.ok(!(k in ca), `leaked ${k}`);
  await expect(400, pa("POST", "customer-portal/complaints", { body: { ...intake, customerCode: B } }), "customerCode in body");
  await expect(400, pa("POST", "customer-portal/complaints", { body: { ...intake, complaintNo: "X1" } }), "complaintNo in body");
  await expect(400, pa("POST", "customer-portal/complaints", { body: { ...intake, severity: "HIGH" } }), "bad severity");
  await expect(400, pa("POST", "customer-portal/complaints", { body: { ...intake, description: "  " } }), "blank description");
  await expect(400, pa("POST", "customer-portal/complaints", { body: { ...intake, quantity: "-1" } }), "bad quantity");
  ib = ok(await pb("POST", "customer-portal/complaints", { body: { ...intake, description: "B의 불만" } }), "B create");
  const internalRow = ok(await call("qms.viewer", "GET", `complaints/${ca.id}`), "internal get");
  assert.equal(internalRow.customerCode, A); assert.equal(internalRow.channel, "PORTAL");
  // 같은 Idempotency-Key 재전송은 같은 불만을 돌려준다
  const key = crypto.randomUUID();
  const one = ok(await pa("POST", "customer-portal/complaints", { body: { ...intake, description: "멱등" }, key }), "idem 1");
  const two = ok(await pa("POST", "customer-portal/complaints", { body: { ...intake, description: "멱등" }, key }), "idem 2");
  assert.equal(one.id, two.id);
});

await step("조회 격리: A는 자기 불만만, 타 고객 불만은 404", async () => {
  const list = ok(await pa("GET", "customer-portal/complaints"), "A list");
  assert.ok(list.some((c) => c.id === ca.id) && !list.some((c) => c.id === ib.id));
  assert.equal(ok(await pa("GET", `customer-portal/complaints/${ca.id}`), "A get").id, ca.id);
  await expect(404, pa("GET", `customer-portal/complaints/${ib.id}`), "A reads B");
  // 사내가 같은 고객 코드로 등록한 불만(내부 메모 포함 가능)은 포털에 보이지 않고 첨부도 못 올린다.
  const inner = ok(await call("qms.engineer", "POST", "complaints", { body: { complaintNo: `IN-${run}`, customerCode: A, description: "내부 메모 포함", severity: "MINOR", receivedAt: new Date().toISOString() } }), "internal create");
  assert.ok(!ok(await pa("GET", "customer-portal/complaints"), "A list 2").some((c) => c.id === inner.id));
  await expect(404, pa("GET", `customer-portal/complaints/${inner.id}`), "A reads internal");
  await expect(404, pa("POST", `customer-portal/complaints/${inner.id}/attachments`, { form: file("x.pdf", pdf("inner")) }), "A uploads to internal");
  await expect(404, pb("GET", `customer-portal/complaints/${ca.id}/attachments`), "B lists A files");
  await expect(404, pb("POST", `customer-portal/complaints/${ca.id}/attachments`, { form: file("x.pdf", pdf("b")) }), "B uploads to A");
});

await step("첨부: PDF·PNG 허용, 같은 내용 멱등, 형식·시그니처·빈 파일 422", async () => {
  const first = ok(await pa("POST", `customer-portal/complaints/${ca.id}/attachments`, { form: file("불량사진.pdf", pdf(run)) }), "pdf");
  assert.equal(first.fileSha256, crypto.createHash("sha256").update(pdf(run)).digest("hex"));
  for (const k of ["storageKey", "uploadedBy", "companyCode", "complaintId"]) assert.ok(!(k in first), `leaked ${k}`);
  const again = ok(await pa("POST", `customer-portal/complaints/${ca.id}/attachments`, { form: file("다른이름.pdf", pdf(run)) }), "again");
  assert.equal(again.id, first.id);
  ok(await pa("POST", `customer-portal/complaints/${ca.id}/attachments`, { form: file("사진.png", png) }), "png");
  await expect(422, pa("POST", `customer-portal/complaints/${ca.id}/attachments`, { form: file("a.exe", Buffer.from("MZ")) }), "exe");
  await expect(422, pa("POST", `customer-portal/complaints/${ca.id}/attachments`, { form: file("fake.pdf", Buffer.from("not a pdf")) }), "signature");
  await expect(422, pa("POST", `customer-portal/complaints/${ca.id}/attachments`, { form: file("empty.pdf", Buffer.alloc(0)) }), "empty");
  await expect(422, send(await portalToken({ customer: A }), "POST", `customer-portal/complaints/${ca.id}/attachments`, { form: new FormData() }), "no file");
  assert.equal(ok(await pa("GET", `customer-portal/complaints/${ca.id}/attachments`), "list").length, 2);
});

await step("개수 상한 10: 초과는 422, 동시 업로드도 상한을 넘지 않음", async () => {
  const have = ok(await pa("GET", `customer-portal/complaints/${ca.id}/attachments`), "list").length;
  const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => pa("POST", `customer-portal/complaints/${ca.id}/attachments`, { form: file(`p${i}.pdf`, pdf(`${run}-${i}`)) })));
  const created = rs.filter((r) => r.status === 201).length;
  assert.equal(created, 10 - have, JSON.stringify(rs.map((r) => r.status)));
  assert.ok(rs.every((r) => r.status === 201 || r.status === 422), JSON.stringify(rs.map((r) => r.status)));
  assert.equal(ok(await pa("GET", `customer-portal/complaints/${ca.id}/attachments`), "list").length, 10);
});

await step("사내: 목록(업로더 포함)·내려받기(해시·헤더·감사), viewer 다운로드 403, 포털 토큰 401", async () => {
  const files = ok(await call("qms.viewer", "GET", `complaints/${ca.id}/attachments`), "internal list");
  assert.equal(files.length, 10); assert.ok(files[0].uploadedBy);
  const target = files.find((f) => f.fileName === "불량사진.pdf");
  const got = await call("qms.inspector", "GET", `complaint-attachments/${target.id}/file`);
  assert.equal(got.status, 200); assert.equal(Buffer.compare(got.body, pdf(run)), 0);
  assert.equal(got.headers.get("x-content-sha256"), target.fileSha256); assert.equal(got.headers.get("x-content-type-options"), "nosniff");
  await expect(403, call("qms.viewer", "GET", `complaint-attachments/${target.id}/file`), "viewer download");
  await expect(401, send(await portalToken({ customer: A }), "GET", `complaint-attachments/${target.id}/file`), "portal download");
  await expect(404, call("qms.engineer", "GET", `complaint-attachments/${target.id}/file`, {}).then(async () => call("qms.engineer", "GET", `complaint-attachments/${crypto.randomUUID()}/file`)), "unknown id");
});

await step("종결된 불만에는 첨부 불가, 비활성화된 고객은 접근 403", async () => {
  const d = ok(await pb("POST", "customer-portal/complaints", { body: { ...intake, description: "종결용" } }), "create for close");
  let row = ok(await call("qms.engineer", "GET", `complaints/${d.id}`), "get");
  for (const stage of ["D0", "D1", "D2", "D3", "D4", "D5", "D6", "D7", "D8"]) {
    row = ok(await call("qms.engineer", "POST", `complaints/${d.id}/stages/${stage}`, { body: { summary: `${stage} 완료` }, version: row.version }), stage);
  }
  assert.equal(row.status, "CLOSED");
  await expect(409, pb("POST", `customer-portal/complaints/${d.id}/attachments`, { form: file("late.pdf", pdf("late")) }), "closed attach");
  const cb = ok(await call("qms.engineer", "GET", `customers?q=${B}`), "find B")[0];
  ok(await call("qms.engineer", "PATCH", `customers/${cb.id}`, { body: { portalEnabled: false }, version: cb.version }), "portal off");
  await expect(403, pb("GET", "customer-portal/complaints"), "disabled customer");
});

await step("상태·SLA: 진행 단계 수·기한이 보이고 단계 완료가 반영된다, 내부 필드 비노출", async () => {
  const v = ok(await pa("GET", `customer-portal/complaints/${ca.id}`), "get");
  assert.equal(v.stagesCompleted, 0); assert.equal(v.stagesTotal, 9);
  const base = new Date(v.receivedAt).getTime();
  assert.equal(new Date(v.due.respondBy).getTime() - base, 2 * 86400000); // 기본 SLA MAJOR 2·5·20
  assert.equal(new Date(v.due.reportBy).getTime() - base, 20 * 86400000);
  assert.equal(v.customerSummary, null);
  for (const k of ["stages", "channel", "createdBy", "disclosedBy", "nonconformanceId", "parentComplaintId"]) assert.ok(!(k in v), `leaked ${k}`);
  const internal = ok(await call("qms.engineer", "GET", `complaints/${ca.id}`), "internal");
  ok(await call("qms.engineer", "POST", `complaints/${ca.id}/stages/D0`, { body: { summary: "D0 내부 서술" }, version: internal.version }), "D0");
  const after = ok(await pa("GET", `customer-portal/complaints/${ca.id}`), "get 2");
  assert.equal(after.stagesCompleted, 1); assert.ok(!JSON.stringify(after).includes("D0 내부 서술"));
});

const summaryBody = { problem: "외관 스크래치", containment: "재고 전수 선별", rootCause: "포장 공정 마찰", correctiveAction: "포장 트레이 교체" };
await step("고객 공개: 작성(engineer)→다른 승인자 공개→포털 노출, 사내 등록 불만도 공개 후에만 보임", async () => {
  const inner = ok(await call("qms.engineer", "POST", "complaints", { body: { complaintNo: `DI-${run}`, customerCode: A, description: "내부 비공개 메모: 원가 문제", severity: "MINOR", receivedAt: new Date().toISOString() } }), "internal create");
  await expect(422, call("qms.approver", "POST", `complaints/${inner.id}/disclose`, { version: inner.version }), "no summary");
  await expect(403, call("qms.viewer", "PUT", `complaints/${inner.id}/customer-summary`, { body: summaryBody, version: inner.version }), "viewer save");
  await expect(401, send(await portalToken({ customer: A }), "PUT", `complaints/${inner.id}/customer-summary`, { body: summaryBody, version: inner.version }), "portal save");
  await expect(400, call("qms.engineer", "PUT", `complaints/${inner.id}/customer-summary`, { body: { ...summaryBody, internalCost: "100" }, version: inner.version }), "extra field");
  await expect(400, call("qms.engineer", "PUT", `complaints/${inner.id}/customer-summary`, { body: { ...summaryBody, rootCause: " " }, version: inner.version }), "blank field");
  let row = ok(await call("qms.allrounder", "PUT", `complaints/${inner.id}/customer-summary`, { body: summaryBody, version: inner.version }), "save");
  assert.equal(row.version, inner.version + 1);
  await expect(409, call("qms.allrounder", "PUT", `complaints/${inner.id}/customer-summary`, { body: summaryBody, version: inner.version }), "stale save");
  await expect(404, pa("GET", `customer-portal/complaints/${inner.id}`), "hidden before disclosure");
  await expect(403, call("qms.allrounder", "POST", `complaints/${inner.id}/disclose`, { version: row.version }), "self disclosure");
  await expect(403, call("qms.engineer", "POST", `complaints/${inner.id}/disclose`, { version: row.version }), "engineer is not approver");
  await expect(409, call("qms.approver", "POST", `complaints/${inner.id}/disclose`, { version: inner.version }), "stale disclose");
  row = ok(await call("qms.approver", "POST", `complaints/${inner.id}/disclose`, { version: row.version }), "disclose");
  assert.ok(row.disclosedAt && row.disclosedBy);
  const v = ok(await pa("GET", `customer-portal/complaints/${inner.id}`), "portal get");
  assert.equal(v.description, "외관 스크래치"); assert.ok(!JSON.stringify(v).includes("원가"));
  assert.equal(v.customerSummary.rootCause, "포장 공정 마찰"); assert.ok(v.customerSummary.disclosedAt);
  for (const k of ["preparedBy", "disclosedBy", "channel"]) assert.ok(!(k in v.customerSummary) && !(k in v), `leaked ${k}`);
  assert.ok(ok(await pa("GET", "customer-portal/complaints"), "list").some((c) => c.id === inner.id));
  const C = `CC${run}`;
  ok(await call("qms.engineer", "POST", "customers", { body: { code: C, name: "고객 C", contactEmail: "c@example.com", portalEnabled: true } }), "customer C");
  await expect(404, as(C)("GET", `customer-portal/complaints/${inner.id}`), "other customer");
  await expect(409, call("qms.allrounder", "PUT", `complaints/${inner.id}/customer-summary`, { body: summaryBody, version: row.version }), "edit after disclosure");
  await expect(409, call("qms.approver", "POST", `complaints/${inner.id}/disclose`, { version: row.version }), "re-disclose");
  // 공개된 사내 불만에는 고객이 증빙을 올릴 수 없다(포털 접수 불만 전용)
  await expect(404, pa("POST", `customer-portal/complaints/${inner.id}/attachments`, { form: file("x.pdf", pdf("disc")) }), "attach to disclosed internal");
});

await step("포털 접수 불만 공개: 동시 공개는 한 번만 성공", async () => {
  const D = `CD${run}`, pd = as(D);
  ok(await call("qms.engineer", "POST", "customers", { body: { code: D, name: "고객 D", contactEmail: "c@example.com", portalEnabled: true } }), "customer D");
  const c = ok(await pd("POST", "customer-portal/complaints", { body: { ...intake, description: "공개 경합" } }), "create");
  const row = ok(await call("qms.engineer", "GET", `complaints/${c.id}`), "get");
  const saved = ok(await call("qms.engineer", "PUT", `complaints/${c.id}/customer-summary`, { body: summaryBody, version: row.version }), "save");
  const rs = await Promise.all([1, 2, 3].map(() => call("qms.approver", "POST", `complaints/${c.id}/disclose`, { version: saved.version })));
  assert.equal(rs.filter((r) => r.status === 201 || r.status === 200).length, 1, JSON.stringify(rs.map((r) => r.status)));
  assert.equal(ok(await pd("GET", `customer-portal/complaints/${c.id}`), "portal").customerSummary.problem, "외관 스크래치");
});

console.log(`customer-portal-e2e: ${passed}/11 passed`);
