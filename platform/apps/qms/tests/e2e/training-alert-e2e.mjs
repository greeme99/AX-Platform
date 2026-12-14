// 교육 만료·미이수 알림(DEC-QMS-WEB-051-4): 임박·만료 알림, 중복 방지, 본인 수신함·권한을 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
// 전제: sub-qms.inspector·approver·reviewer가 이미 감사 기록을 남겨 사용자 디렉터리에 있어야 한다(p13과 같음).
// 재교육 기한 초과(RETRAINING_OVERDUE)는 30일 지난 과제가 필요해 E2E 대신 단위 테스트(retrainingOverdue)로 검증한다.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=1000`)).json()).access_token);
async function call(user, method, path, { body } = {}) {
  const headers = { authorization: `Bearer ${await token(user)}` };
  if (body) headers["content-type"] = "application/json";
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
const DAY = 24 * 3_600_000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const [INSPECTOR, APPROVER, REVIEWER] = ["sub-qms.inspector", "sub-qms.approver", "sub-qms.reviewer"];
const mkCourse = async (tag, months) => ok(await call("qms.engineer", "POST", "training-courses", { body: { courseNo: `TA${tag}-${run}`, title: `알림 ${tag}`, targetRoles: ["qms:inspector"], validityMonths: months } }), "course");
const record = async (courseId, traineeId, completedAt) => ok(await call("qms.engineer", "POST", `training-courses/${courseId}/records`, { body: { traineeId, result: "PASS", completedAt } }), "record");
const mine = async (user, query = "") => ok(await call(user, "GET", `training-alerts${query}`), "alerts");
const scan = async () => ok(await call("qms.engineer", "POST", "training-alerts/scan"), "scan");

let exp, expd, fine;
await step("임박·만료 알림 생성, 유효한 이수는 알리지 않음, 재스캔은 중복 없음", async () => {
  exp = await mkCourse("E", 1); expd = await mkCourse("X", 1); fine = await mkCourse("F", 12);
  await record(exp.id, INSPECTOR, ago(20)); // 1개월 유효 → 약 10일 뒤 만료(임박)
  await record(expd.id, APPROVER, ago(60)); // 이미 만료
  await record(fine.id, REVIEWER, ago(1)); // 12개월 유효
  const first = await scan();
  assert.ok(first.created >= 2, JSON.stringify(first));
  const a = (await mine("qms.inspector")).filter((x) => x.courseId === exp.id);
  assert.equal(a.length, 1); assert.equal(a[0].kind, "EXPIRING"); assert.equal(a[0].courseNo, `TAE-${run}`); assert.equal(a[0].readAt, null);
  const b = (await mine("qms.approver")).filter((x) => x.courseId === expd.id);
  assert.equal(b.length, 1); assert.equal(b[0].kind, "EXPIRED");
  assert.equal((await mine("qms.reviewer")).filter((x) => x.courseId === fine.id).length, 0);
  assert.equal((await scan()).created, 0);
  assert.equal((await mine("qms.inspector")).filter((x) => x.courseId === exp.id).length, 1);
});

await step("수신함은 본인 것만, 전체 조회는 관리 역할만", async () => {
  assert.equal((await mine("qms.inspector")).filter((x) => x.courseId === expd.id).length, 0);
  await expect(403, call("qms.viewer", "GET", "training-alerts?all=true"), "viewer all");
  await expect(403, call("qms.inspector", "GET", "training-alerts?all=true"), "inspector all");
  await expect(400, call("qms.viewer", "GET", "training-alerts?all=maybe"), "bad all");
  const all = await mine("qms.reviewer", "?all=true");
  assert.ok(all.some((x) => x.courseId === exp.id) && all.some((x) => x.courseId === expd.id));
  await expect(403, call("qms.viewer", "POST", "training-alerts/scan"), "viewer cannot scan");
  await expect(403, call("qms.inspector", "POST", "training-alerts/scan"), "inspector cannot scan");
});

await step("읽음 처리는 본인만(남의 알림 404), 멱등", async () => {
  const a = (await mine("qms.inspector")).find((x) => x.courseId === exp.id);
  await expect(404, call("qms.approver", "POST", `training-alerts/${a.id}/read`), "other user");
  await expect(404, call("qms.inspector", "POST", `training-alerts/${crypto.randomUUID()}/read`), "unknown");
  const r1 = ok(await call("qms.inspector", "POST", `training-alerts/${a.id}/read`), "read");
  assert.ok(r1.readAt);
  const r2 = ok(await call("qms.inspector", "POST", `training-alerts/${a.id}/read`), "read again");
  assert.equal(r2.readAt, r1.readAt);
});

await step("새로 이수하면 만료 알림은 이력으로 남고 새 알림은 생기지 않는다", async () => {
  await record(exp.id, INSPECTOR, new Date().toISOString());
  assert.equal((await scan()).created, 0);
  assert.equal((await mine("qms.inspector")).filter((x) => x.courseId === exp.id).length, 1);
  const ms = ok(await call("qms.inspector", "GET", "training/me"), "me").find((c) => c.courseId === exp.id);
  assert.equal(ms.state, "QUALIFIED");
});

console.log(`training-alert-e2e: ${passed}/4 passed`);
