// 교육 회차(계획·일정)·배정·출석·취소(DEC-QMS-WEB-051-1)를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
// 전제: 이수자로 쓰는 sub-qms.inspector·approver·reviewer·viewer는 이미 감사 기록을 남겨 사용자 디렉터리에 있어야 한다(p13과 같음).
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
const U = (name) => `sub-qms.${name}`;
const [INSPECTOR, APPROVER, REVIEWER, ENGINEER] = [U("inspector"), U("approver"), U("reviewer"), U("engineer")];

let course, past, future;
const newSession = (courseId, startsAt, capacity, extra = {}) => call("qms.engineer", "POST", `training-courses/${courseId}/sessions`, { body: { startsAt, capacity, location: "교육장 A", instructor: "홍길동", ...extra } });
const enroll = (sessionId, traineeIds, user = "qms.engineer") => call(user, "POST", `training-sessions/${sessionId}/enrollments`, { body: { traineeIds } });
const attend = (sessionId, entries, user = "qms.engineer") => call(user, "POST", `training-sessions/${sessionId}/attendance`, { body: { entries } });

await step("회차 등록: 입력 검증·권한·목록", async () => {
  course = ok(await call("qms.engineer", "POST", "training-courses", { body: { courseNo: `TS-${run}`, title: "회차 시험 과정", targetRoles: ["qms:inspector"], validityMonths: 12 } }), "course");
  past = ok(await newSession(course.id, at(-HOUR), 2), "past session");
  future = ok(await newSession(course.id, at(2 * DAY), 5), "future session");
  assert.equal(past.status, "PLANNED"); assert.equal(past.enrolled, 0);
  await expect(400, newSession(course.id, at(DAY), 0), "capacity 0");
  await expect(400, newSession(course.id, at(DAY), 501), "capacity 501");
  await expect(400, newSession(course.id, "내일", 5), "bad date");
  await expect(422, newSession(course.id, at(-31 * DAY), 5), "too far in past");
  await expect(422, newSession(course.id, at(401 * DAY), 5), "too far in future");
  await expect(400, call("qms.engineer", "POST", `training-courses/${course.id}/sessions`, { body: { startsAt: at(DAY), capacity: 5, status: "CANCELLED" } }), "status not accepted");
  await expect(404, newSession(crypto.randomUUID(), at(DAY), 5), "unknown course");
  for (const user of ["qms.viewer", "qms.inspector", "qms.approver"]) await expect(403, call(user, "POST", `training-courses/${course.id}/sessions`, { body: { startsAt: at(DAY), capacity: 5 } }), `${user} cannot create`);
  const list = ok(await call("qms.viewer", "GET", `training-courses/${course.id}/sessions`), "list");
  assert.equal(list.length, 2);
});

await step("배정: 멱등·정원 초과 409·모르는 사용자 422·권한", async () => {
  const first = ok(await enroll(past.id, [INSPECTOR, APPROVER]), "enroll");
  assert.deepEqual([first.added, first.skipped, first.enrolled], [2, 0, 2]);
  const again = ok(await enroll(past.id, [INSPECTOR]), "re-enroll");
  assert.deepEqual([again.added, again.skipped], [0, 1]);
  await expect(409, enroll(past.id, [REVIEWER]), "capacity 2 exceeded");
  await expect(422, enroll(future.id, [`nobody-${run}`]), "unknown trainee");
  await expect(400, enroll(future.id, []), "empty list");
  await expect(400, enroll(future.id, [INSPECTOR, INSPECTOR]), "duplicate ids");
  await expect(403, enroll(future.id, [INSPECTOR], "qms.viewer"), "viewer cannot enroll");
  await expect(404, enroll(crypto.randomUUID(), [INSPECTOR]), "unknown session");
  ok(await enroll(future.id, [INSPECTOR]), "enroll future");
  const rows = ok(await call("qms.viewer", "GET", `training-sessions/${past.id}/enrollments`), "enrollments");
  assert.deepEqual(rows.map((r) => r.attendance).sort(), ["ENROLLED", "ENROLLED"]);
  await expect(403, call("qms.inspector", "GET", `training-sessions/${past.id}/enrollments`), "inspector cannot read roster");
});

await step("출석: 미시작 409·본인 403·미배정 422·중복 422, 출석은 이수 기록 PASS를 만든다", async () => {
  await expect(409, attend(future.id, [{ traineeId: INSPECTOR, attended: true }]), "not started");
  await expect(403, attend(past.id, [{ traineeId: ENGINEER, attended: true }]), "self attendance");
  await expect(422, attend(past.id, [{ traineeId: REVIEWER, attended: true }]), "not enrolled");
  await expect(422, attend(past.id, [{ traineeId: INSPECTOR, attended: true }, { traineeId: INSPECTOR, attended: false }]), "duplicate entries");
  await expect(403, attend(past.id, [{ traineeId: INSPECTOR, attended: true }], "qms.viewer"), "viewer cannot");
  const done = ok(await attend(past.id, [{ traineeId: INSPECTOR, attended: true }, { traineeId: APPROVER, attended: false }]), "attend");
  assert.deepEqual([done.attended, done.absent], [1, 1]);
  const rows = ok(await call("qms.viewer", "GET", `training-sessions/${past.id}/enrollments`), "enrollments");
  const mine = rows.find((r) => r.traineeId === INSPECTOR);
  assert.equal(mine.attendance, "ATTENDED"); assert.ok(mine.recordId);
  assert.equal(rows.find((r) => r.traineeId === APPROVER).attendance, "ABSENT");
  const recs = ok(await call("qms.viewer", "GET", `training-courses/${course.id}/records`), "records");
  assert.equal(recs.filter((r) => r.traineeId === INSPECTOR && r.result === "PASS").length, 1);
  assert.equal(recs.filter((r) => r.traineeId === APPROVER).length, 0);
  const me = ok(await call("qms.inspector", "GET", "training/me"), "me").find((c) => c.courseId === course.id);
  assert.equal(me.state, "QUALIFIED");
  await expect(409, attend(past.id, [{ traineeId: INSPECTOR, attended: true }]), "already recorded");
});

await step("동시 배정: 정원 1에 3명이 동시에 신청하면 1명만 성공", async () => {
  const s = ok(await newSession(course.id, at(DAY), 1), "capacity 1");
  const results = await Promise.all([APPROVER, REVIEWER, INSPECTOR].map((t) => enroll(s.id, [t])));
  assert.equal(results.filter((r) => r.status === 201).length, 1, JSON.stringify(results.map((r) => r.status)));
  assert.equal(results.filter((r) => r.status === 409).length, 2);
  const list = ok(await call("qms.viewer", "GET", `training-courses/${course.id}/sessions`), "list");
  assert.equal(list.find((x) => x.id === s.id).enrolled, 1);
});

await step("동시 출석: 같은 배정을 동시에 처리해도 이수 기록은 1건", async () => {
  const s = ok(await newSession(course.id, at(-HOUR), 3), "session");
  ok(await enroll(s.id, [REVIEWER]), "enroll");
  const results = await Promise.all([1, 2, 3].map(() => attend(s.id, [{ traineeId: REVIEWER, attended: true }])));
  assert.equal(results.filter((r) => r.status === 201).length, 1, JSON.stringify(results.map((r) => r.status)));
  assert.equal(results.filter((r) => r.status === 409).length, 2);
  const recs = ok(await call("qms.viewer", "GET", `training-courses/${course.id}/records`), "records");
  assert.equal(recs.filter((r) => r.traineeId === REVIEWER && r.result === "PASS").length, 1);
});

await step("취소: 출석 기록 있으면 409, 취소된 회차는 배정·출석 불가, 내 회차 목록", async () => {
  await expect(409, call("qms.engineer", "POST", `training-sessions/${past.id}/cancel`), "has attendance");
  await expect(403, call("qms.viewer", "POST", `training-sessions/${future.id}/cancel`), "viewer cannot cancel");
  const c = ok(await call("qms.engineer", "POST", `training-sessions/${future.id}/cancel`), "cancel");
  assert.equal(c.status, "CANCELLED");
  await expect(409, call("qms.engineer", "POST", `training-sessions/${future.id}/cancel`), "cancel twice");
  await expect(409, enroll(future.id, [APPROVER]), "enroll cancelled");
  await expect(404, call("qms.engineer", "POST", `training-sessions/${crypto.randomUUID()}/cancel`), "unknown session");
  const mine = ok(await call("qms.inspector", "GET", "training/my-sessions"), "my sessions").filter((m) => m.courseId === course.id);
  assert.ok(mine.some((m) => m.sessionId === past.id && m.attendance === "ATTENDED"));
  assert.ok(mine.some((m) => m.sessionId === future.id && m.sessionStatus === "CANCELLED"));
  assert.ok(mine.every((m) => m.courseNo === `TS-${run}`));
  // 출석·배정은 비활성 과정에서 막힌다
  const s = ok(await newSession(course.id, at(-HOUR), 2), "for inactive");
  ok(await enroll(s.id, [APPROVER]), "enroll before inactive");
  const cur = ok(await call("qms.engineer", "GET", `training-courses/${course.id}`), "course");
  const res = await fetch(`${API}/training-courses/${course.id}`, { method: "PATCH", headers: { authorization: `Bearer ${await token("qms.engineer")}`, "content-type": "application/json", "if-match-version": String(cur.version), "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ active: false }) });
  assert.equal(res.status, 200);
  await expect(409, attend(s.id, [{ traineeId: APPROVER, attended: true }]), "inactive course");
  await expect(409, newSession(course.id, at(DAY), 2), "session on inactive course");
});

console.log(`training-session-e2e: ${passed}/6 passed`);
