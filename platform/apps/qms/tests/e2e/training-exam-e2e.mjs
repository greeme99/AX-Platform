// 교육 시험(DEC-QMS-WEB-051-2): 정의·정답 비노출·채점·재응시 상한·동시 응시를 실 PostgreSQL·OIDC 모드 API에서 검증한다. 실행 방법은 tests/e2e/README.md.
// 전제: sub-qms.inspector·approver는 이미 감사 기록을 남겨 사용자 디렉터리에 있어야 한다(p13과 같음).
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
const HOUR = 3_600_000;
const at = (ms) => new Date(Date.now() + ms).toISOString();
const [INSPECTOR, APPROVER] = ["sub-qms.inspector", "sub-qms.approver"];
const QUESTIONS = [
  { text: "1+1?", choices: ["1", "2", "3"], answer: 1 },
  { text: "2+2?", choices: ["3", "4"], answer: 1 },
  { text: "3+3?", choices: ["6", "7"], answer: 0 },
  { text: "4+4?", choices: ["8", "9", "10", "11"], answer: 0 },
];
const RIGHT = [1, 1, 0, 0], HALF = [1, 1, 1, 1], WRONG = [0, 0, 1, 1];
const putExam = (courseId, body, user = "qms.engineer") => call(user, "PUT", `training-courses/${courseId}/exam`, { body });
const submit = (courseId, answers, user = "qms.inspector") => call(user, "POST", `training-courses/${courseId}/exam/attempts`, { body: { answers } });
const take = (courseId, user = "qms.inspector") => call(user, "GET", `training-courses/${courseId}/exam/take`);
const attendOnce = async (courseId, trainee) => {
  const s = ok(await call("qms.engineer", "POST", `training-courses/${courseId}/sessions`, { body: { startsAt: at(-HOUR), capacity: 5 } }), "session");
  ok(await call("qms.engineer", "POST", `training-sessions/${s.id}/enrollments`, { body: { traineeIds: [trainee] } }), "enroll");
  ok(await call("qms.engineer", "POST", `training-sessions/${s.id}/attendance`, { body: { entries: [{ traineeId: trainee, attended: true }] } }), "attend");
};

let course;
await step("시험 정의: 검증·권한·정답 비노출", async () => {
  course = ok(await call("qms.engineer", "POST", "training-courses", { body: { courseNo: `TX-${run}`, title: "시험 과정", targetRoles: ["qms:inspector"], validityMonths: 12 } }), "course");
  await expect(404, take(course.id), "no exam yet");
  await expect(400, putExam(course.id, { passScore: 0, maxAttempts: 2, questions: QUESTIONS }), "passScore 0");
  await expect(400, putExam(course.id, { passScore: 101, maxAttempts: 2, questions: QUESTIONS }), "passScore 101");
  await expect(400, putExam(course.id, { passScore: 70, maxAttempts: 11, questions: QUESTIONS }), "maxAttempts 11");
  await expect(400, putExam(course.id, { passScore: 70, maxAttempts: 2, questions: [QUESTIONS[0]] }), "one question");
  await expect(400, putExam(course.id, { passScore: 70, maxAttempts: 2, questions: [{ text: "q", choices: ["a"], answer: 0 }, QUESTIONS[0]] }), "one choice");
  await expect(422, putExam(course.id, { passScore: 70, maxAttempts: 2, questions: [{ text: "q", choices: ["a", "b"], answer: 2 }, QUESTIONS[0]] }), "answer out of range");
  await expect(422, putExam(course.id, { passScore: 70, maxAttempts: 2, questions: [{ text: "q", choices: ["a", "a"], answer: 0 }, QUESTIONS[0]] }), "duplicate choices");
  for (const user of ["qms.viewer", "qms.inspector", "qms.reviewer"]) await expect(403, putExam(course.id, { passScore: 70, maxAttempts: 2, questions: QUESTIONS }, user), `${user} cannot put`);
  await expect(404, putExam(crypto.randomUUID(), { passScore: 70, maxAttempts: 2, questions: QUESTIONS }), "unknown course");
  const exam = ok(await putExam(course.id, { passScore: 70, maxAttempts: 2, questions: QUESTIONS }), "put");
  assert.equal(exam.version, 1);
  await expect(403, call("qms.viewer", "GET", `training-courses/${course.id}/exam`), "viewer cannot read answers");
  assert.equal(ok(await call("qms.reviewer", "GET", `training-courses/${course.id}/exam`), "full").questions[0].answer, 1);
  const t = ok(await take(course.id), "take");
  assert.ok(!JSON.stringify(t).includes('"answer"'), "answers must not be exposed");
  assert.equal(t.questions.length, 4); assert.equal(t.passScore, 70); assert.equal(t.eligible, false); assert.equal(t.reason, "ATTENDANCE_REQUIRED");
});

await step("출석은 기록만 하고 이수는 시험이 정한다", async () => {
  await expect(409, submit(course.id, RIGHT), "attempt before attendance");
  await attendOnce(course.id, INSPECTOR);
  const recs = ok(await call("qms.viewer", "GET", `training-courses/${course.id}/records`), "records");
  assert.equal(recs.filter((r) => r.traineeId === INSPECTOR).length, 0);
  assert.equal(ok(await call("qms.inspector", "GET", "training/me"), "me").find((c) => c.courseId === course.id).state, "MISSING");
  const t = ok(await take(course.id), "take");
  assert.equal(t.eligible, true); assert.equal(t.attemptsLeft, 2);
});

await step("채점: 형식 오류 400은 횟수 제외, 불합격 FAIL → 합격 PASS, 정답 미노출", async () => {
  await expect(400, submit(course.id, [1, 1, 0]), "wrong length");
  await expect(400, submit(course.id, [1, 1, 0, 9]), "choice out of range");
  await expect(400, submit(course.id, [1, 1, 0, "a"]), "not integer");
  assert.equal(ok(await take(course.id), "take").attemptsLeft, 2);
  const fail = ok(await submit(course.id, HALF), "half");
  assert.deepEqual([fail.score, fail.result, fail.attemptsLeft], [50, "FAIL", 1]);
  assert.ok(!JSON.stringify(fail).includes("answer"));
  assert.equal(ok(await call("qms.inspector", "GET", "training/me"), "me").find((c) => c.courseId === course.id).state, "MISSING");
  const pass = ok(await submit(course.id, RIGHT), "right");
  assert.deepEqual([pass.score, pass.result, pass.attemptsLeft], [100, "PASS", 0]);
  assert.equal(ok(await call("qms.inspector", "GET", "training/me"), "me").find((c) => c.courseId === course.id).state, "QUALIFIED");
  const recs = ok(await call("qms.viewer", "GET", `training-courses/${course.id}/records`), "records").filter((r) => r.traineeId === INSPECTOR);
  assert.deepEqual(recs.map((r) => r.result).sort(), ["FAIL", "PASS"]);
  const t = ok(await take(course.id), "take");
  assert.equal(t.eligible, false); assert.equal(t.reason, "ALREADY_PASSED");
  await expect(409, submit(course.id, RIGHT), "already passed");
});

await step("재응시 상한: 소진 409, 재출석하면 다시 응시 가능", async () => {
  await attendOnce(course.id, APPROVER);
  assert.equal(ok(await submit(course.id, WRONG, "qms.approver"), "1st").result, "FAIL");
  assert.equal(ok(await submit(course.id, WRONG, "qms.approver"), "2nd").attemptsLeft, 0);
  assert.equal(ok(await take(course.id, "qms.approver"), "take").reason, "NO_ATTEMPTS_LEFT");
  await expect(409, submit(course.id, RIGHT, "qms.approver"), "no attempts left");
  await new Promise((r) => setTimeout(r, 20));
  await attendOnce(course.id, APPROVER);
  const t = ok(await take(course.id, "qms.approver"), "take");
  assert.equal(t.eligible, true); assert.equal(t.attemptsLeft, 2);
  assert.equal(ok(await submit(course.id, RIGHT, "qms.approver"), "retake").result, "PASS");
});

await step("정의 변경은 이후 응시에만 적용, 버전 증가, 응시자 권한 검사", async () => {
  const exam = ok(await putExam(course.id, { passScore: 100, maxAttempts: 3, questions: QUESTIONS.slice(0, 3) }), "put again");
  assert.equal(exam.version, 2);
  const t = ok(await take(course.id), "take");
  assert.equal(t.questions.length, 3); assert.equal(t.passScore, 100);
  await expect(409, submit(course.id, [1, 1, 0], "qms.engineer"), "no attendance for this user");
  await expect(404, submit(crypto.randomUUID(), [1, 1, 0]), "unknown course");
});

await step("동시 응시: 상한 2에 3건 동시 불합격 제출하면 2건만 성공", async () => {
  const c = ok(await call("qms.engineer", "POST", "training-courses", { body: { courseNo: `TY-${run}`, title: "동시 시험", targetRoles: ["qms:inspector"] } }), "course2");
  ok(await putExam(c.id, { passScore: 70, maxAttempts: 2, questions: QUESTIONS }), "put");
  await attendOnce(c.id, INSPECTOR);
  const results = await Promise.all([1, 2, 3].map(() => submit(c.id, WRONG)));
  assert.equal(results.filter((r) => r.status === 201).length, 2, JSON.stringify(results.map((r) => r.status)));
  assert.equal(results.filter((r) => r.status === 409).length, 1);
  const recs = ok(await call("qms.viewer", "GET", `training-courses/${c.id}/records`), "records");
  assert.equal(recs.filter((r) => r.traineeId === INSPECTOR && r.result === "FAIL").length, 2);
});

console.log(`training-exam-e2e: ${passed}/6 passed`);
