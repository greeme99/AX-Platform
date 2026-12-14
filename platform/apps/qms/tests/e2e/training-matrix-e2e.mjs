// 교육 역량 매트릭스(DEC-QMS-WEB-051-3): 배정자(기록 없음)·상태 요약·상태 필터·응시 대기를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
// 전제: sub-qms.inspector·approver·reviewer가 이미 감사 기록을 남겨 사용자 디렉터리에 있어야 한다(p13과 같음).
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
const HOUR = 3_600_000, DAY = 24 * HOUR;
const at = (ms) => new Date(Date.now() + ms).toISOString();
const [INSPECTOR, APPROVER, REVIEWER] = ["sub-qms.inspector", "sub-qms.approver", "sub-qms.reviewer"];
const mkCourse = async (tag) => ok(await call("qms.engineer", "POST", "training-courses", { body: { courseNo: `TM${tag}-${run}`, title: `매트릭스 ${tag}`, targetRoles: ["qms:inspector"], validityMonths: 12 } }), "course");
const mkSession = async (courseId, startsAt, ids) => { const s = ok(await call("qms.engineer", "POST", `training-courses/${courseId}/sessions`, { body: { startsAt, capacity: 5 } }), "session"); ok(await call("qms.engineer", "POST", `training-sessions/${s.id}/enrollments`, { body: { traineeIds: ids } }), "enroll"); return s; };
const attend = (sid, entries) => call("qms.engineer", "POST", `training-sessions/${sid}/attendance`, { body: { entries } });
const matrix = async (courseId, query = "", user = "qms.viewer") => ok(await call(user, "GET", `training/matrix?courseId=${courseId}${query}`), "matrix")[0];
const row = (m, id) => m.trainees.find((t) => t.traineeId === id);

let c1, s1;
await step("배정만 된 사람도 매트릭스에 나온다(MISSING, 다음 회차), 요약·필터·권한", async () => {
  c1 = await mkCourse("A");
  s1 = await mkSession(c1.id, at(2 * DAY), [INSPECTOR, APPROVER]);
  const m = await matrix(c1.id);
  assert.equal(m.trainees.length, 2);
  for (const id of [INSPECTOR, APPROVER]) { const r = row(m, id); assert.equal(r.state, "MISSING"); assert.equal(r.nextSession.sessionId, s1.id); assert.equal(r.awaitingExam, false); assert.equal(r.latestResult, null); }
  assert.deepEqual(m.summary, { QUALIFIED: 0, EXPIRING: 0, EXPIRED: 0, RETRAINING: 0, MISSING: 2 });
  assert.equal((await matrix(c1.id, "&state=QUALIFIED")).trainees.length, 0);
  assert.equal((await matrix(c1.id, "&state=MISSING")).trainees.length, 2);
  await expect(400, call("qms.viewer", "GET", `training/matrix?courseId=${c1.id}&state=NOPE`), "bad state");
  await expect(403, call("qms.inspector", "GET", `training/matrix?courseId=${c1.id}`), "inspector cannot read matrix");
});

await step("출석 처리 후 QUALIFIED·다음 회차 없음, 요약은 필터와 무관", async () => {
  const past = await mkSession(c1.id, at(-HOUR), [INSPECTOR]);
  ok(await attend(past.id, [{ traineeId: INSPECTOR, attended: true }]), "attend");
  const m = await matrix(c1.id, "&state=QUALIFIED");
  assert.equal(m.trainees.length, 1);
  assert.equal(m.trainees[0].traineeId, INSPECTOR); assert.equal(m.trainees[0].state, "QUALIFIED");
  assert.equal(m.summary.QUALIFIED, 1); assert.equal(m.summary.MISSING, 1);
  const full = await matrix(c1.id);
  assert.equal(row(full, APPROVER).nextSession.sessionId, s1.id);
  assert.equal(row(full, INSPECTOR).nextSession.sessionId, s1.id); // INSPECTOR는 미래 회차에도 배정돼 있다
});

await step("회차 취소하면 다음 회차가 사라진다(배정 흔적은 MISSING으로 남음)", async () => {
  ok(await call("qms.engineer", "POST", `training-sessions/${s1.id}/cancel`), "cancel");
  const m = await matrix(c1.id);
  assert.equal(row(m, APPROVER).nextSession, null); assert.equal(row(m, APPROVER).state, "MISSING");
  assert.equal(row(m, INSPECTOR).nextSession, null);
});

await step("시험 과정: 출석 후 응시 대기(awaitingExam), 합격하면 해제", async () => {
  const c2 = await mkCourse("B");
  ok(await call("qms.engineer", "PUT", `training-courses/${c2.id}/exam`, { body: { passScore: 50, maxAttempts: 2, questions: [{ text: "q1", choices: ["a", "b"], answer: 0 }, { text: "q2", choices: ["a", "b"], answer: 1 }] } }), "exam");
  const s = await mkSession(c2.id, at(-HOUR), [REVIEWER, INSPECTOR]);
  ok(await attend(s.id, [{ traineeId: REVIEWER, attended: true }, { traineeId: INSPECTOR, attended: false }]), "attend");
  let m = await matrix(c2.id);
  assert.equal(row(m, REVIEWER).awaitingExam, true); assert.equal(row(m, REVIEWER).state, "MISSING");
  assert.equal(row(m, INSPECTOR), undefined); // 결석 처리된 배정은 매트릭스에 남기지 않는다
  ok(await call("qms.reviewer", "POST", `training-courses/${c2.id}/exam/attempts`, { body: { answers: [0, 1] } }), "pass");
  m = await matrix(c2.id);
  assert.equal(row(m, REVIEWER).awaitingExam, false); assert.equal(row(m, REVIEWER).state, "QUALIFIED");
});

console.log(`training-matrix-e2e: ${passed}/4 passed`);
