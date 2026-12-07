// P13 교육체계(과정·이수 기록·재교육·자격 상태·검사 차단)를 실 PostgreSQL·OIDC 모드 API로 검증한다(DEC-QMS-WEB-039). 실행 방법은 tests/e2e/README.md.
// 검사 Lot에 PLM 제품 검증이 걸리므로 Mock PLM 연계 API(4071)에서 돌린다: QMS_API=http://127.0.0.1:4071/api/v1
// 검사 차단 과정은 회사 전체 검사원에 적용되므로, 끝에서(실패해도) 이 실행이 만든 과정을 모두 비활성화한다.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user, company = "1000") => (tokens[`${user}@${company}`] ??= (await (await fetch(`${IDP}/__token?user=${user}&company=${company}`)).json()).access_token);
async function call(user, method, path, { body, form, version, company, key } = {}) {
  const headers = { authorization: `Bearer ${await token(user, company)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = key ?? crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const PRODUCT = "0190f5f8-7c20-7000-8000-00000000a001"; // Mock PLM 활성 제품 PCB-A100
const DAY = 86_400_000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const INSPECTOR = "sub-qms.inspector", ENGINEER = "sub-qms.engineer";
const created = []; // 정리 대상 과정 id
const courseBody = (suffix, extra = {}) => ({ courseNo: `TC-${suffix}-${run}`, title: `교육 ${suffix}`, targetRoles: ["qms:inspector"], ...extra });
async function newCourse(suffix, extra) { const c = ok(await call("qms.engineer", "POST", "training-courses", { body: courseBody(suffix, extra) }), `create ${suffix}`); created.push(c.id); return c; }
const record = (user, courseId, body) => call(user, "POST", `training-courses/${courseId}/records`, { body });
const myState = async (user, courseId) => ok(await call(user, "GET", "training/me"), "me").find((c) => c.courseId === courseId)?.state;

const pdf = (rev) => Buffer.from(`%PDF-1.4\n교육 SOP Rev.${rev} ${run}\n%%EOF`);
const fileForm = (name, content) => { const form = new FormData(); form.append("file", new Blob([content]), name); return form; };
// 개정을 만들고 3자 서명 후 EFFECTIVE 까지 진행한다(작성 author, 검토 reviewer, 승인·발효 approver).
async function publish(author, docId, revision) {
  let v = ok(await call(author, "POST", `documents/${docId}/versions`, { body: { revision, changeSummary: `Rev.${revision}` } }), "new version");
  v = ok(await call(author, "PUT", `document-versions/${v.id}/file`, { form: fileForm(`SOP_${revision}.pdf`, pdf(revision)), version: v.version }), "upload");
  v = ok(await call(author, "POST", `document-versions/${v.id}/submit`, { body: { comment: "제출" }, version: v.version }), "submit");
  v = ok(await call("qms.reviewer", "POST", `document-versions/${v.id}/review`, { body: { result: "APPROVED", comment: "적합" }, version: v.version }), "review");
  v = ok(await call("qms.approver", "POST", `document-versions/${v.id}/approve`, { body: { comment: "승인" }, version: v.version }), "approve");
  return ok(await call("qms.approver", "POST", `document-versions/${v.id}/release`, { body: { comment: "발효" }, version: v.version }), "release");
}

let doc, main, lot, spec;
try {
  await step("준비: SOP Rev.A EFFECTIVE, 검사 Lot(검사원이 디렉터리에 등록됨)", async () => {
    doc = ok(await call("qms.engineer", "POST", "documents", { body: { docNo: `SOP-TR-${run}`, title: "교육 연계 SOP", category: "SOP", revision: "A", changeSummary: "제정" } }), "doc");
    let a = doc.versions[0];
    a = ok(await call("qms.engineer", "PUT", `document-versions/${a.id}/file`, { form: fileForm("SOP_A.pdf", pdf("A")), version: a.version }), "upload A");
    a = ok(await call("qms.engineer", "POST", `document-versions/${a.id}/submit`, { body: { comment: "제출" }, version: a.version }), "submit A");
    a = ok(await call("qms.reviewer", "POST", `document-versions/${a.id}/review`, { body: { result: "APPROVED", comment: "적합" }, version: a.version }), "review A");
    a = ok(await call("qms.approver", "POST", `document-versions/${a.id}/approve`, { body: { comment: "승인" }, version: a.version }), "approve A");
    a = ok(await call("qms.approver", "POST", `document-versions/${a.id}/release`, { body: { comment: "발효" }, version: a.version }), "release A"); // 과정 없음 → 재교육 no-op
    assert.equal(a.status, "EFFECTIVE");
    const j = (user, path, body, version) => call(user, "POST", path, { body, version });
    spec = ok(await j("qms.engineer", "inspection-specifications", { code: `TR-${run}`, revision: "A", inspectionType: "OUTGOING", productId: PRODUCT, effectiveFrom: new Date().toISOString(), characteristics: [{ code: "DIM", name: "치수", valueType: "NUMERIC", required: true, lowerSpecLimit: "9.5", upperSpecLimit: "10.5", unit: "mm" }] }), "spec");
    spec = ok(await j("qms.engineer", `inspection-specifications/${spec.id}/submit`, { comment: "제출" }, spec.version), "spec submit");
    spec = ok(await j("qms.reviewer", `inspection-specifications/${spec.id}/review`, { result: "APPROVED", comment: "검토" }, spec.version), "spec review");
    spec = ok(await j("qms.approver", `inspection-specifications/${spec.id}/activate`, { comment: "승인" }, spec.version), "spec activate");
    lot = ok(await j("qms.inspector", "inspection-lots", { inspectionType: "OUTGOING", productId: PRODUCT, lotNo: `TR-${run}`, quantity: "10", sourceReference: { sourceSystem: "ERP", referenceType: "PO", referenceId: `PO-${run}` } }), "lot");
    lot = ok(await j("qms.inspector", `inspection-lots/${lot.id}/start`, { comment: "시작" }, lot.version), "start");
  });

  await step("과정 생성: 역할 403·입력 400·타사 문서 422·중복 409, 열람 역할", async () => {
    for (const user of ["qms.viewer", "qms.inspector", "qms.approver", "qms.reviewer"]) await expect(403, call(user, "POST", "training-courses", { body: courseBody("X") }), `${user} cannot create`);
    await expect(400, call("qms.engineer", "POST", "training-courses", { body: courseBody("X", { targetRoles: [] }) }), "empty roles");
    await expect(400, call("qms.engineer", "POST", "training-courses", { body: courseBody("X", { targetRoles: ["qms:admin"] }) }), "unknown role");
    await expect(400, call("qms.engineer", "POST", "training-courses", { body: courseBody("X", { targetRoles: ["qms:inspector", "qms:inspector"] }) }), "dup roles");
    await expect(400, call("qms.engineer", "POST", "training-courses", { body: courseBody("X", { validityMonths: 0 }) }), "validity 0");
    await expect(400, call("qms.engineer", "POST", "training-courses", { body: courseBody("X", { validityMonths: 121 }) }), "validity 121");
    await expect(400, call("qms.engineer", "POST", "training-courses", { body: { ...courseBody("X"), courseNo: "bad no!" } }), "bad courseNo");
    await expect(400, call("qms.engineer", "POST", "training-courses", { body: { ...courseBody("X"), active: false } }), "active not accepted on create");
    await expect(422, call("qms.engineer", "POST", "training-courses", { body: courseBody("X", { documentId: crypto.randomUUID() }) }), "unknown document");
    main = await newCourse("MAIN", { documentId: doc.id, validityMonths: 12 });
    assert.equal(main.active, true);
    assert.equal(main.blockInspection, false);
    assert.equal(main.version, 1);
    assert.equal(main.document.docNo, `SOP-TR-${run}`);
    assert.equal(main.document.effectiveRevision, "A");
    await expect(409, call("qms.engineer", "POST", "training-courses", { body: courseBody("MAIN") }), "duplicate courseNo");
    for (const user of ["qms.inspector", "qms.viewer", "qms.approver"]) {
      assert.equal(ok(await call(user, "GET", `training-courses/${main.id}`), `${user} get`).courseNo, main.courseNo);
      assert.ok(ok(await call(user, "GET", "training-courses"), `${user} list`).some((c) => c.id === main.id));
    }
  });

  await step("과정 수정: If-Match-Version·역할·빈 본문·문서 해제", async () => {
    await expect(403, call("qms.inspector", "PATCH", `training-courses/${main.id}`, { version: 1, body: { title: "x" } }), "inspector cannot patch");
    await expect(409, call("qms.engineer", "PATCH", `training-courses/${main.id}`, { version: 9, body: { title: "x" } }), "version conflict");
    await expect(400, call("qms.engineer", "PATCH", `training-courses/${main.id}`, { body: { title: "x" } }), "version header required");
    await expect(422, call("qms.engineer", "PATCH", `training-courses/${main.id}`, { version: 1, body: {} }), "empty patch");
    await expect(400, call("qms.engineer", "PATCH", `training-courses/${main.id}`, { version: 1, body: { courseNo: "NEW" } }), "courseNo not editable");
    main = ok(await call("qms.engineer", "PATCH", `training-courses/${main.id}`, { version: 1, body: { title: "교육 MAIN(수정)", targetRoles: ["qms:inspector", "qms:viewer"] } }), "patch");
    assert.equal(main.version, 2);
    assert.equal(main.title, "교육 MAIN(수정)");
    assert.deepEqual(main.targetRoles, ["qms:inspector", "qms:viewer"]);
    const tmp = await newCourse("TMP", { documentId: doc.id });
    const cleared = ok(await call("qms.engineer", "PATCH", `training-courses/${tmp.id}`, { version: 1, body: { documentId: null, validityMonths: 6 } }), "clear document");
    assert.equal(cleared.documentId, null);
    assert.equal(cleared.document, null);
    assert.equal(cleared.validityMonths, 6);
  });

  await step("이수 기록: 본인 403·미지 이수자 422·미래 422·최근 기록 이전 422·입력 400·역할 403, PASS는 개정 스냅샷·만료일, 멱등", async () => {
    await expect(403, record("qms.engineer", main.id, { traineeId: ENGINEER, result: "PASS" }), "self record (SoD)");
    await expect(422, record("qms.engineer", main.id, { traineeId: `nobody-${run}`, result: "PASS" }), "unknown trainee");
    await expect(422, record("qms.engineer", main.id, { traineeId: INSPECTOR, result: "PASS", completedAt: new Date(Date.now() + 2 * DAY).toISOString() }), "future completedAt");
    await expect(400, record("qms.engineer", main.id, { traineeId: INSPECTOR, result: "MAYBE" }), "bad result");
    await expect(400, record("qms.engineer", main.id, { traineeId: INSPECTOR, result: "PASS", expiresAt: ago(-1) }), "expiresAt not accepted");
    for (const user of ["qms.viewer", "qms.inspector", "qms.approver"]) await expect(403, record(user, main.id, { traineeId: INSPECTOR, result: "PASS" }), `${user} cannot record`);
    await expect(404, record("qms.engineer", crypto.randomUUID(), { traineeId: INSPECTOR, result: "PASS" }), "unknown course");
    const now = new Date();
    const completedAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(); // 이번 달 1일 → 12개월 뒤 같은 날
    const key = crypto.randomUUID();
    const r = ok(await call("qms.engineer", "POST", `training-courses/${main.id}/records`, { key, body: { traineeId: INSPECTOR, result: "PASS", completedAt } }), "pass");
    assert.equal(r.result, "PASS");
    assert.equal(r.documentRevision, "A");
    assert.equal(r.recordedBy, ENGINEER);
    assert.equal(r.expiresAt, new Date(Date.UTC(now.getUTCFullYear() + 1, now.getUTCMonth(), 1)).toISOString());
    const replay = ok(await call("qms.engineer", "POST", `training-courses/${main.id}/records`, { key, body: { traineeId: INSPECTOR, result: "PASS", completedAt } }), "replay");
    assert.equal(replay.id, r.id);
    const list = ok(await call("qms.viewer", "GET", `training-courses/${main.id}/records`), "records");
    assert.equal(list.length, 1);
    await expect(422, record("qms.engineer", main.id, { traineeId: INSPECTOR, result: "FAIL", completedAt: new Date(Date.parse(completedAt) - DAY).toISOString() }), "backdated before latest record");
    assert.equal(await myState("qms.inspector", main.id), "QUALIFIED");
    assert.equal(await myState("qms.engineer", main.id), undefined, "engineer is not a target role");
  });

  await step("만료 상태: 만료 EXPIRED·30일 이내 EXPIRING, FAIL만 있으면 MISSING, 유효기간 없으면 QUALIFIED", async () => {
    const exp = await newCourse("EXP", { validityMonths: 1 }), soon = await newCourse("SOON", { validityMonths: 1 }), fail = await newCourse("FAIL", { validityMonths: 1 }), forever = await newCourse("FOREVER");
    const e = ok(await record("qms.engineer", exp.id, { traineeId: INSPECTOR, result: "PASS", completedAt: ago(40) }), "exp");
    ok(await record("qms.engineer", soon.id, { traineeId: INSPECTOR, result: "PASS", completedAt: ago(20) }), "soon");
    const f = ok(await record("qms.engineer", fail.id, { traineeId: INSPECTOR, result: "FAIL" }), "fail");
    assert.equal(f.expiresAt, null);
    ok(await record("qms.engineer", forever.id, { traineeId: INSPECTOR, result: "PASS" }), "forever");
    assert.ok(new Date(e.expiresAt).getTime() < Date.now());
    const me = ok(await call("qms.inspector", "GET", "training/me"), "me");
    const state = (c) => me.find((x) => x.courseId === c.id)?.state;
    assert.deepEqual([state(exp), state(soon), state(fail), state(forever)], ["EXPIRED", "EXPIRING", "MISSING", "QUALIFIED"]);
    const item = me.find((x) => x.courseId === main.id);
    assert.deepEqual(Object.keys(item).sort(), ["blockInspection", "completedAt", "courseId", "courseNo", "document", "documentRevision", "expiresAt", "state", "title", "validityMonths"]);
    assert.equal(ok(await call("qms.viewer", "GET", "training/me"), "viewer me").some((x) => x.courseId === main.id), true, "main targets viewer too");
    assert.equal(ok(await call("qms.viewer", "GET", "training/me"), "viewer me").some((x) => x.courseId === exp.id), false, "inspector-only course is not listed for viewer");
  });

  await step("문서 새 개정 EFFECTIVE → RETRAINING, FAIL은 닫지 못하고 PASS가 닫음, matrix 반영", async () => {
    const b = await publish("qms.allrounder", doc.id, "B");
    assert.equal(b.status, "EFFECTIVE");
    assert.equal(await myState("qms.inspector", main.id), "RETRAINING");
    const row = (m) => m.find((c) => c.courseId === main.id).trainees.find((t) => t.traineeId === INSPECTOR);
    let m = ok(await call("qms.viewer", "GET", `training/matrix?courseId=${main.id}`), "matrix");
    assert.equal(row(m).state, "RETRAINING");
    assert.equal(row(m).retrainingRevision, "B");
    assert.equal(row(m).documentRevision, "A");
    ok(await record("qms.engineer", main.id, { traineeId: INSPECTOR, result: "FAIL" }), "fail record");
    assert.equal(await myState("qms.inspector", main.id), "RETRAINING");
    const pass = ok(await record("qms.engineer", main.id, { traineeId: INSPECTOR, result: "PASS" }), "pass record");
    assert.equal(pass.documentRevision, "B");
    assert.equal(await myState("qms.inspector", main.id), "QUALIFIED");
    m = ok(await call("qms.viewer", "GET", `training/matrix?courseId=${main.id}`), "matrix 2");
    assert.equal(row(m).state, "QUALIFIED");
    assert.equal(row(m).retrainingRevision, null);
    assert.equal(row(m).documentRevision, "B");
    assert.equal(row(m).displayName, "qms.inspector");
    assert.equal(ok(await call("qms.viewer", "GET", `training-courses/${main.id}/records`), "records").length, 3, "PASS A, FAIL, PASS B");
    await expect(403, call("qms.inspector", "GET", `training/matrix?courseId=${main.id}`), "inspector cannot read matrix");
    await expect(400, call("qms.viewer", "GET", "training/matrix?courseId=x"), "bad courseId");
  });

  await step("검사 차단: 검사 차단 과정 미이수 검사원 측정 403(과정 번호), PASS 후 허용, 비활성 과정은 차단 안 함", async () => {
    const blk = await newCourse("BLK", { blockInspection: true });
    const measure = () => call("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { version: lot.version, body: { characteristicCode: "DIM", numericValue: "10.0", measuredAt: new Date().toISOString() } });
    const denied = await expect(403, measure(), "blocked");
    assert.match(denied.detail, new RegExp(blk.courseNo));
    ok(await record("qms.engineer", blk.id, { traineeId: INSPECTOR, result: "FAIL" }), "fail does not qualify");
    await expect(403, measure(), "still blocked after FAIL");
    ok(await call("qms.engineer", "PATCH", `training-courses/${blk.id}`, { version: blk.version, body: { active: false } }), "deactivate");
    ok(await measure(), "inactive course does not block");
    const blk2 = await newCourse("BLK2", { blockInspection: true });
    await expect(403, measure(), "blocked again by new course");
    ok(await record("qms.engineer", blk2.id, { traineeId: INSPECTOR, result: "PASS" }), "pass");
    lot = ok(await call("qms.inspector", "GET", `inspection-lots/${lot.id}`), "lot");
    ok(await measure(), "allowed after PASS");
  });

  await step("타사 격리", async () => {
    await expect(404, call("qms.viewer", "GET", `training-courses/${main.id}`, { company: "2000" }), "other company GET");
    await expect(404, call("qms.viewer", "GET", `training-courses/${main.id}/records`, { company: "2000" }), "other company records");
    await expect(404, call("qms.engineer", "PATCH", `training-courses/${main.id}`, { company: "2000", version: main.version, body: { title: "x" } }), "other company PATCH");
    await expect(404, call("qms.engineer", "POST", `training-courses/${main.id}/records`, { company: "2000", body: { traineeId: INSPECTOR, result: "PASS" } }), "other company record");
    await expect(404, call("qms.viewer", "GET", `training/matrix?courseId=${main.id}`, { company: "2000" }), "other company matrix");
    assert.ok(!ok(await call("qms.viewer", "GET", "training-courses", { company: "2000" }), "other list").some((c) => created.includes(c.id)));
    assert.ok(!ok(await call("qms.inspector", "GET", "training/me", { company: "2000" }), "other me").some((c) => created.includes(c.courseId)));
    await expect(422, call("qms.engineer", "POST", "training-courses", { company: "2000", body: courseBody("OTHER", { documentId: doc.id }) }), "other company document");
    // 같은 과정 번호도 회사별로 따로 쓸 수 있다.
    const other = ok(await call("qms.engineer", "POST", "training-courses", { company: "2000", body: courseBody("MAIN") }), "same courseNo in other company");
    created.push(other.id);
  });
} finally {
  // 이 실행이 만든 과정을 비활성화(검사 차단·요약 건수가 다른 검증에 남지 않게). 타사 과정은 해당 회사 토큰으로.
  for (const id of created) {
    for (const company of ["1000", "2000"]) {
      const g = await call("qms.engineer", "GET", `training-courses/${id}`, { company });
      if (g.status === 200 && g.body.active) await call("qms.engineer", "PATCH", `training-courses/${id}`, { company, version: g.body.version, body: { active: false } });
    }
  }
}

console.log(`P13 E2E: ${passed} steps passed`);
