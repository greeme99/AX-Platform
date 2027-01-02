// 설비 보전 예방보전 계획·작업지시(DEC-QMS-WEB-053-2): 검증·권한·발행 동시성·시작/완료/취소·다음 예정일·폐기 연쇄를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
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
const DAY = 86_400_000;
const day = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const E = "qms.engineer";
const newAsset = async (tag) => ok(await call(E, "POST", "maintenance-assets", { body: { assetNo: `MP-${tag}-${run}`, name: `PM 대상 ${tag}` } }), "asset");
const newPlan = async (asset, extra = {}) => ok(await call(E, "POST", "maintenance-plans", { body: { assetId: asset.id, title: "윤활 점검", intervalDays: 30, firstDueOn: day(-2), ...extra } }), "plan");
const getPlan = async (asset, id) => (ok(await call(E, "GET", `maintenance-plans?assetId=${asset.id}`), "plans")).find((p) => p.id === id);
const issue = (plan, version) => call(E, "POST", `maintenance-plans/${plan.id}/orders`, { version });
const ord = (o, op, body, version = o.version, user = E) => call(user, "POST", `maintenance-orders/${o.id}/${op}`, { body, version });

let asset; let plan; let order;
await step("계획 등록: 입력 검증·권한·퇴역 설비·미등록 설비", async () => {
  asset = await newAsset("A");
  const base = { assetId: asset.id, title: "윤활 점검", intervalDays: 30, firstDueOn: day(-2) };
  const create = (body, user = E) => call(user, "POST", "maintenance-plans", { body });
  await expect(400, create({ ...base, title: "" }), "empty title");
  await expect(400, create({ ...base, intervalDays: 0 }), "zero interval");
  await expect(400, create({ ...base, intervalDays: 3651 }), "too long interval");
  await expect(400, create({ ...base, assetId: "x" }), "bad uuid");
  await expect(422, create({ ...base, firstDueOn: "2026-02-30" }), "invalid date");
  await expect(422, create({ ...base, firstDueOn: day(-90) }), "too old due");
  await expect(422, create({ ...base, assetId: crypto.randomUUID() }), "unknown asset");
  for (const user of ["qms.viewer", "qms.reviewer", "qms.approver"]) await expect(403, create(base, user), `${user} cannot create`);
  plan = ok(await create(base), "create");
  assert.equal(plan.status, "ACTIVE"); assert.equal(plan.nextDueOn.slice(0, 10), day(-2));
  const dead = await newAsset("R");
  ok(await call(E, "POST", `maintenance-assets/${dead.id}/status`, { body: { status: "RETIRED", reason: "폐기" }, version: dead.version }), "retire");
  await expect(409, create({ ...base, assetId: dead.id }), "retired asset");
  assert.equal((ok(await call("qms.viewer", "GET", `maintenance-plans?assetId=${asset.id}&status=ACTIVE`), "viewer list")).length, 1);
});

await step("발행 동시성: 세 건 동시에 한 건만 성공, 열린 지시가 있으면 재발행 409", async () => {
  const rs = await Promise.all([issue(plan, plan.version), issue(plan, plan.version), issue(plan, plan.version)]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409]);
  order = rs.find((r) => r.status === 201).body;
  assert.equal(order.orderNo, `${asset.assetNo}-PM01`); assert.equal(order.status, "OPEN"); assert.equal(order.dueOn.slice(0, 10), day(-2));
  const fresh = await getPlan(asset, plan.id);
  await expect(409, issue(plan, fresh.version), "open order exists");
  await expect(403, call("qms.viewer", "POST", `maintenance-plans/${plan.id}/orders`, { version: fresh.version }), "viewer");
  assert.equal(ok(await call("qms.viewer", "GET", `maintenance-orders?overdue=true&assetId=${asset.id}`), "overdue").length, 1);
  assert.equal(ok(await call("qms.viewer", "GET", `maintenance-orders?overdue=false&assetId=${asset.id}`), "not overdue").length, 0);
});

await step("시작·완료: 상태 전이·NG 메모·실시일 검증·다음 예정일·설비 이력", async () => {
  await expect(409, ord(order, "complete", { result: "OK" }), "complete before start");
  await expect(409, ord(order, "start", undefined, order.version + 5), "stale version");
  order = ok(await ord(order, "start"), "start");
  assert.equal(order.status, "IN_PROGRESS"); assert.equal(order.startedBy, "sub-qms.engineer");
  await expect(409, ord(order, "start"), "double start");
  await expect(400, ord(order, "complete", { result: "MAYBE" }), "bad result");
  await expect(422, ord(order, "complete", { result: "NG" }), "NG needs note");
  await expect(422, ord(order, "complete", { result: "OK", doneOn: day(3) }), "future doneOn");
  await expect(403, ord(order, "complete", { result: "OK" }, order.version, "qms.reviewer"), "reviewer");
  order = ok(await ord(order, "complete", { result: "NG", note: "벨트 마모, 교체 필요", doneOn: day(-1) }), "complete");
  assert.equal(order.status, "DONE"); assert.equal(order.result, "NG");
  const p = await getPlan(asset, plan.id);
  assert.equal(p.lastDoneOn.slice(0, 10), day(-1)); assert.equal(p.nextDueOn.slice(0, 10), day(29));
  const detail = ok(await call(E, "GET", `maintenance-assets/${asset.id}`), "asset detail");
  assert.ok(detail.events.some((e) => e.kind === "PM_DONE" && e.note.startsWith(`${order.orderNo} NG`)));
  await expect(409, ord(order, "cancel", { reason: "x" }), "cancel done");
  plan = p;
  const second = ok(await issue(plan, plan.version), "reissue");
  assert.equal(second.orderNo, `${asset.assetNo}-PM02`); assert.equal(second.dueOn.slice(0, 10), day(29));
  order = second;
});

await step("취소·비활성: 사유 필수, 비활성 계획은 발행 불가", async () => {
  await expect(400, ord(order, "cancel", {}), "reason required");
  order = ok(await ord(order, "cancel", { reason: "라인 중단" }), "cancel");
  assert.equal(order.status, "CANCELLED");
  plan = await getPlan(asset, plan.id);
  await expect(409, call(E, "POST", `maintenance-plans/${plan.id}/deactivate`, { version: plan.version + 9 }), "stale deactivate");
  plan = ok(await call(E, "POST", `maintenance-plans/${plan.id}/deactivate`, { version: plan.version }), "deactivate");
  assert.equal(plan.status, "INACTIVE");
  await expect(409, issue(plan, plan.version), "inactive issue");
  await expect(409, call(E, "POST", `maintenance-plans/${plan.id}/deactivate`, { version: plan.version }), "double deactivate");
});

await step("설비 폐기 연쇄: 활성 계획 비활성화·열린 지시 취소", async () => {
  const a = await newAsset("C");
  const p = await newPlan(a);
  const o = ok(await issue(p, p.version), "issue");
  const fresh = ok(await call(E, "GET", `maintenance-assets/${a.id}`), "asset");
  ok(await call(E, "POST", `maintenance-assets/${a.id}/status`, { body: { status: "RETIRED", reason: "노후 폐기" }, version: fresh.version }), "retire");
  assert.equal((await getPlan(a, p.id)).status, "INACTIVE");
  assert.equal(ok(await call(E, "GET", `maintenance-orders/${o.id}`), "order").status, "CANCELLED");
  await expect(404, call(E, "GET", `maintenance-orders/${crypto.randomUUID()}`), "unknown order");
});

console.log(`maintenance plan e2e: ${passed}/5 passed`);
