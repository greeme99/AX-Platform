// 설비 보전 고장(사후) 보전(DEC-QMS-WEB-053-3): 접수 검증·설비 정지 연동·수리·검증(수리자 불가)·다운타임·NCR/CAPA 참조·취소 복구를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
async function call(user, method, path, { body, version } = {}) {
  const headers = { authorization: `Bearer ${await token(user)}` };
  if (body) headers["content-type"] = "application/json";
  if (version !== undefined) headers["if-match-version"] = String(version);
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, body: type.includes("json") ? await res.json() : null };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)?.slice(0, 300)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const E = "qms.engineer";
const newAsset = async (tag) => ok(await call(E, "POST", "maintenance-assets", { body: { assetNo: `MB-${tag}-${run}`, name: `고장 대상 ${tag}` } }), "asset");
const getAsset = async (a) => ok(await call(E, "GET", `maintenance-assets/${a.id}`), "asset");
const report = (body, user = E) => call(user, "POST", "maintenance-breakdowns", { body });
const bd = (b, op, body, version = b.version, user = E) => call(user, "POST", `maintenance-breakdowns/${b.id}/${op}`, { body, version });

let asset; let b; let ncr; let capa;
await step("접수: 입력 검증·권한·정지 연동·중복 정지 409", async () => {
  asset = await newAsset("A");
  const base = { assetId: asset.id, symptom: "프레스 유압 누유", stopsAsset: true };
  await expect(400, report({ ...base, symptom: "" }), "empty symptom");
  await expect(400, report({ ...base, stopsAsset: "yes" }), "bad bool");
  await expect(400, report({ ...base, occurredAt: "yesterday" }), "bad time");
  await expect(422, report({ ...base, occurredAt: new Date(Date.now() + 3_600_000).toISOString() }), "future time");
  await expect(422, report({ ...base, assetId: crypto.randomUUID() }), "unknown asset");
  await expect(422, report({ ...base, ncrId: crypto.randomUUID() }), "unknown ncr");
  await expect(422, report({ ...base, capaId: crypto.randomUUID() }), "unknown capa");
  for (const user of ["qms.viewer", "qms.reviewer", "qms.approver"]) await expect(403, report(base, user), `${user} cannot report`);
  assert.equal((await getAsset(asset)).status, "RUNNING");
  const occurredAt = new Date(Date.now() - 90 * 60_000).toISOString();
  b = ok(await report({ ...base, occurredAt }), "report");
  assert.equal(b.status, "REPORTED"); assert.equal(b.breakdownNo, `${asset.assetNo}-BD01`);
  const a = await getAsset(asset);
  assert.equal(a.status, "STOPPED");
  assert.ok(a.events.some((e) => e.kind === "BREAKDOWN") && a.events.some((e) => e.kind === "STATUS_CHANGED" && e.toStatus === "STOPPED"));
  await expect(409, report(base), "already stopped");
  const minor = ok(await report({ assetId: asset.id, symptom: "경미한 소음", stopsAsset: false }), "non-stop report");
  assert.equal(minor.breakdownNo, `${asset.assetNo}-BD02`);
  ok(await bd(minor, "cancel", { reason: "오접수" }), "cancel minor");
});

await step("수리: 시작·완료 상태 전이, NCR·CAPA 참조 기록(자동 생성 없음)", async () => {
  ncr = ok(await call(E, "POST", "nonconformances", { body: { sourceType: "PROCESS", severity: "MAJOR", description: `유압 누유 ${run}`, affectedReference: { sourceSystem: "MES", referenceType: "LOT", referenceId: `L-${run}` } } }), "ncr");
  capa = ok(await call(E, "POST", "capas", { body: { title: `유압 호스 교체 ${run}`, sourceReference: { sourceSystem: "QMS", referenceType: "NCR", referenceId: ncr.id }, dueDate: "2027-12-31" } }), "capa");
  await expect(409, bd(b, "repaired", { cause: "c", action: "a" }), "repaired before start");
  await expect(409, bd(b, "start-repair", undefined, b.version + 5), "stale version");
  b = ok(await bd(b, "start-repair"), "start");
  assert.equal(b.status, "IN_REPAIR"); assert.equal(b.repairStartedBy, "sub-qms.engineer");
  await expect(409, bd(b, "start-repair"), "double start");
  await expect(400, bd(b, "repaired", { cause: "호스 파손" }), "action required");
  await expect(422, bd(b, "repaired", { cause: "c", action: "a", ncrId: crypto.randomUUID() }), "unknown ncr on repair");
  b = ok(await bd(b, "repaired", { cause: "호스 파손", action: "호스 교체", ncrId: ncr.id, capaId: capa.id }), "repaired");
  assert.equal(b.status, "REPAIRED"); assert.equal(b.ncrId, ncr.id); assert.equal(b.capaId, capa.id);
  assert.equal((await getAsset(asset)).status, "STOPPED");
});

await step("검증: 수리자 불가·권한·다운타임·설비 복귀·이력", async () => {
  await expect(403, bd(b, "verify", {}, b.version, E), "engineer cannot verify");
  await expect(403, bd(b, "verify", {}, b.version, "qms.viewer"), "viewer cannot verify");
  await expect(409, bd(b, "verify", {}, b.version + 5, "qms.reviewer"), "stale version");
  b = ok(await bd(b, "verify", { note: "누유 없음 확인" }, b.version, "qms.reviewer"), "verify");
  assert.equal(b.status, "VERIFIED"); assert.equal(b.verifiedBy, "sub-qms.reviewer");
  assert.ok(b.downtimeMinutes >= 90 && b.downtimeMinutes < 100, `downtime ${b.downtimeMinutes}`);
  const a = await getAsset(asset);
  assert.equal(a.status, "RUNNING");
  assert.ok(a.events.some((e) => e.kind === "BREAKDOWN_FIXED" && e.note.startsWith(b.breakdownNo)));
  await expect(409, bd(b, "cancel", { reason: "x" }), "cancel verified");
  assert.equal(ok(await call("qms.viewer", "GET", `maintenance-breakdowns?assetId=${asset.id}&status=VERIFIED`), "list").length, 1);
});

await step("취소: 정지시킨 설비 복구, 사유 필수", async () => {
  const a2 = await newAsset("B");
  const b2 = ok(await report({ assetId: a2.id, symptom: "센서 오류", stopsAsset: true }), "report");
  assert.equal((await getAsset(a2)).status, "STOPPED");
  await expect(400, bd(b2, "cancel", {}), "reason required");
  const c = ok(await bd(b2, "cancel", { reason: "오접수" }), "cancel");
  assert.equal(c.status, "CANCELLED");
  assert.equal((await getAsset(a2)).status, "RUNNING");
  await expect(404, call(E, "GET", `maintenance-breakdowns/${crypto.randomUUID()}`), "unknown");
  const dead = await newAsset("C");
  ok(await call(E, "POST", `maintenance-assets/${dead.id}/status`, { body: { status: "RETIRED", reason: "폐기" }, version: dead.version }), "retire");
  await expect(409, report({ assetId: dead.id, symptom: "x", stopsAsset: false }), "retired asset");
});

console.log(`maintenance breakdown e2e: ${passed}/4 passed`);
