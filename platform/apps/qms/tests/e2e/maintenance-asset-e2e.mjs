// 설비 보전 설비 마스터·이력(DEC-QMS-WEB-053-1): 입력 검증·권한·중복·계측기 참조·수정·상태 전이·동시 변경을 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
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
const no = (tag) => `MA-${tag}-${run}`;
const create = (body, user = "qms.engineer") => call(user, "POST", "maintenance-assets", { body });
const st = (a, body, version = a.version, user = "qms.engineer") => call(user, "POST", `maintenance-assets/${a.id}/status`, { body, version });
const today = new Date().toISOString().slice(0, 10);

let gauge; let asset;
await step("등록: 입력 검증·권한·계측기 참조·중복", async () => {
  gauge = ok(await call("qms.engineer", "POST", "equipment", { body: { code: `GA-${run}`, name: "참조용 설비", equipmentCategory: "PRODUCTION" } }), "gauge");
  const base = { assetNo: no("A"), name: "프레스 1호기", line: "L1", location: "A동 1층" };
  await expect(400, create({ ...base, assetNo: "bad no!" }), "bad assetNo");
  await expect(400, create({ ...base, name: "" }), "empty name");
  await expect(400, create({ ...base, gaugeEquipmentId: "not-a-uuid" }), "bad uuid");
  await expect(422, create({ ...base, installedOn: "2026-02-30" }), "invalid date");
  await expect(422, create({ ...base, installedOn: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10) }), "future installedOn");
  await expect(422, create({ ...base, gaugeEquipmentId: crypto.randomUUID() }), "unknown gauge");
  for (const user of ["qms.viewer", "qms.reviewer", "qms.approver", "qms.inspector"]) await expect(403, create(base, user), `${user} cannot create`);
  asset = ok(await create({ ...base, gaugeEquipmentId: gauge.id, installedOn: "2024-05-01" }), "create");
  assert.equal(asset.status, "RUNNING"); assert.equal(asset.version, 1); assert.equal(asset.gaugeEquipmentId, gauge.id);
  await expect(409, create(base), "duplicate assetNo");
});

await step("조회: 필터·상세·이력 첫 항목", async () => {
  const list = ok(await call("qms.viewer", "GET", "maintenance-assets?status=RUNNING&line=L1"), "list");
  assert.ok(list.some((a) => a.id === asset.id)); assert.ok(list.every((a) => a.status === "RUNNING" && a.line === "L1"));
  assert.equal(ok(await call("qms.viewer", "GET", `maintenance-assets?line=NOPE-${run}`), "other line").length, 0);
  await expect(400, call("qms.viewer", "GET", "maintenance-assets?status=NOPE"), "bad status");
  await expect(403, call("qms.inspector", "GET", "maintenance-assets"), "inspector cannot list");
  const d = ok(await call("qms.reviewer", "GET", `maintenance-assets/${asset.id}`), "detail");
  assert.equal(d.assetNo, no("A")); assert.equal(d.events.length, 1); assert.equal(d.events[0].kind, "REGISTERED"); assert.equal(d.events[0].toStatus, "RUNNING");
  await expect(404, call("qms.viewer", "GET", `maintenance-assets/${crypto.randomUUID()}`), "unknown");
});

await step("수정: 버전·권한·참조 검증·비우기·이력", async () => {
  const patch = (body, version = asset.version, user = "qms.engineer") => call(user, "PATCH", `maintenance-assets/${asset.id}`, { body, version });
  await expect(400, patch({}), "nothing to update");
  await expect(400, patch({ name: "" }), "empty name");
  await expect(409, patch({ name: "새 이름" }, 99), "stale version");
  await expect(403, patch({ name: "새 이름" }, asset.version, "qms.viewer"), "viewer cannot");
  await expect(422, patch({ gaugeEquipmentId: crypto.randomUUID() }), "unknown gauge");
  asset = ok(await patch({ name: "프레스 1호기(개조)", location: null, gaugeEquipmentId: null }), "patch");
  assert.equal(asset.name, "프레스 1호기(개조)"); assert.equal(asset.location, null); assert.equal(asset.gaugeEquipmentId, null); assert.equal(asset.line, "L1"); assert.equal(asset.version, 2);
  const d = ok(await call("qms.viewer", "GET", `maintenance-assets/${asset.id}`), "detail");
  assert.deepEqual(d.events.map((e) => e.kind), ["UPDATED", "REGISTERED"]);
});

await step("상태 전이: 사유·전이 규칙·폐기 불변·동시 변경", async () => {
  await expect(400, st(asset, { status: "BROKEN" }), "bad status");
  await expect(422, st(asset, { status: "STOPPED" }), "stop needs reason");
  await expect(409, st(asset, { status: "RUNNING", reason: "x" }), "same state");
  await expect(409, st(asset, { status: "STOPPED", reason: "점검" }, 99), "stale version");
  await expect(403, st(asset, { status: "STOPPED", reason: "점검" }, asset.version, "qms.viewer"), "viewer cannot");
  asset = ok(await st(asset, { status: "STOPPED", reason: "정기 점검" }), "stop");
  assert.equal(asset.status, "STOPPED");
  asset = ok(await st(asset, { status: "RUNNING" }), "run again");
  assert.equal(asset.status, "RUNNING");
  const race = ok(await create({ assetNo: no("B"), name: "동시 변경용" }), "second asset");
  const results = await Promise.all([1, 2, 3].map(() => st(race, { status: "STOPPED", reason: "동시" })));
  assert.equal(results.filter((r) => r.status === 201).length, 1, JSON.stringify(results.map((r) => r.status)));
  assert.equal(results.filter((r) => r.status === 409).length, 2);
  asset = ok(await st(asset, { status: "RETIRED", reason: "노후 폐기" }), "retire");
  await expect(409, st(asset, { status: "RUNNING" }, asset.version), "retired is final");
  await expect(409, call("qms.engineer", "PATCH", `maintenance-assets/${asset.id}`, { body: { name: "x" }, version: asset.version }), "patch retired");
  const d = ok(await call("qms.viewer", "GET", `maintenance-assets/${asset.id}`), "detail");
  assert.deepEqual(d.events.map((e) => e.kind), ["STATUS_CHANGED", "STATUS_CHANGED", "STATUS_CHANGED", "UPDATED", "REGISTERED"]);
  assert.equal(d.events[0].fromStatus, "RUNNING"); assert.equal(d.events[0].toStatus, "RETIRED"); assert.equal(d.events[0].note, "노후 폐기");
});

console.log(`maintenance-asset-e2e: ${passed}/4 passed`);
