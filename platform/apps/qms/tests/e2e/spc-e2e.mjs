// P2 실시간 SPC(측정 즉시 Nelson 판정·TREND NCR 멱등·GATE 완료 차단·관리도·공정능력·계수형)를 실 PostgreSQL·OIDC 모드 API로 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4070/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}`)).json()).access_token);

async function call(user, method, path, { body, version, key } = {}) {
  const headers = { authorization: `Bearer ${await token(user)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = key ?? crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const CODE = `SPC-${run}`;
const productId = crypto.randomUUID();
// 패턴 없는 잡음(σ 단위). 교대·연속 증가·한쪽 쏠림이 없어 안정 구간에서 규칙이 울리지 않는다.
const NOISE = [0.3, -1.2, 0.8, 1.5, -0.4, -0.9, 0.1, 1.1, -1.6, 0.6, 0.2, -0.7, 1.3, -0.2, 0.5, -1.1, 0.9, -0.3, 1.4, -0.8];
const characteristics = [
  { code: "DIM", name: "치수", valueType: "NUMERIC", required: true, unit: "mm", lowerSpecLimit: "9.5", upperSpecLimit: "10.5", spc: { enabled: true, chart: "IMR", action: "NCR" } },
  { code: "GAP", name: "간극", valueType: "NUMERIC", required: false, unit: "mm", lowerSpecLimit: "4", upperSpecLimit: "9", spc: { enabled: true, chart: "XBAR_R", subgroupSize: 5, action: "GATE", rules: [1, 2, 3, 5] } },
];
let lot1, lot2, trendNcrId, gateSignal;

async function newLot(label) {
  const lot = ok(await call("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "IN_PROCESS", productId, lotNo: `${label}-${run}`, quantity: "50", sourceReference: { sourceSystem: "MES", referenceType: "WO", referenceId: `WO-${run}-${label}` } } }), `lot ${label}`);
  return ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/start`, { body: { comment: "시작" }, version: lot.version }), `start ${label}`);
}
async function measure(lot, code, value) {
  const m = ok(await call("qms.inspector", "POST", `inspection-lots/${lot.id}/measurements`, { body: { characteristicCode: code, numericValue: String(value), measuredAt: new Date().toISOString() }, version: lot.version }), `measure ${code}=${value}`);
  lot.version += 1;
  return m;
}

await step("SPC 설정 검증(TEXT 특성 422, X̄-R 부분군 누락 422) 후 검사기준 발효", async () => {
  const base = { code: CODE, revision: "A", inspectionType: "IN_PROCESS", productId, effectiveFrom: new Date().toISOString() };
  assert.equal((await call("qms.engineer", "POST", "inspection-specifications", { body: { ...base, characteristics: [{ code: "VIS", name: "외관", valueType: "TEXT", required: true, spc: { enabled: true, chart: "IMR", action: "WARN" } }] } })).status, 422);
  assert.equal((await call("qms.engineer", "POST", "inspection-specifications", { body: { ...base, characteristics: [{ ...characteristics[1], spc: { enabled: true, chart: "XBAR_R", action: "GATE" } }] } })).status, 422);
  assert.equal((await call("qms.engineer", "POST", "inspection-specifications", { body: { ...base, characteristics: [{ ...characteristics[0], spc: { enabled: true, chart: "IMR", action: "NCR", rules: [9] } }] } })).status, 400);
  let spec = ok(await call("qms.engineer", "POST", "inspection-specifications", { body: { ...base, characteristics } }), "spec");
  spec = ok(await call("qms.engineer", "POST", `inspection-specifications/${spec.id}/submit`, { body: { comment: "제출" }, version: spec.version }), "submit");
  spec = ok(await call("qms.reviewer", "POST", `inspection-specifications/${spec.id}/review`, { body: { result: "APPROVED", comment: "검토" }, version: spec.version }), "review");
  ok(await call("qms.approver", "POST", `inspection-specifications/${spec.id}/activate`, { body: { comment: "승인" }, version: spec.version }), "activate");
  const list = ok(await call("qms.viewer", "GET", "spc/characteristics"), "characteristics");
  const dim = list.find((c) => c.specificationCode === CODE && c.characteristicCode === "DIM");
  assert.equal(dim.spc.chart, "IMR");
  assert.equal(list.find((c) => c.specificationCode === CODE && c.characteristicCode === "GAP").spc.subgroupSize, 5);
});

await step("I-MR: 안정 20점은 신호 없음, 이탈 측정 즉시 Nelson 1 신호 + TREND NCR", async () => {
  lot1 = await newLot("L1");
  for (const z of NOISE) assert.equal((await measure(lot1, "DIM", (10 + z * 0.1).toFixed(3))).spcSignal, null);
  const m = await measure(lot1, "DIM", "14");
  assert.ok(m.spcSignal, "signal expected");
  assert.ok(m.spcSignal.rules.includes(1));
  assert.equal(m.spcSignal.action, "NCR");
  assert.equal(m.spcSignal.status, "OPEN");
  assert.ok(m.spcSignal.value > m.spcSignal.ucl);
  trendNcrId = m.spcSignal.nonconformanceId;
  const ncr = ok(await call("qms.viewer", "GET", `nonconformances/${trendNcrId}`), "trend ncr");
  assert.equal(ncr.sourceType, "TREND");
  assert.equal(ncr.inspectionLotId, lot1.id);
  assert.match(ncr.description, /Nelson rule/);
});

await step("같은 Lot·특성 재위반은 신호만 추가, TREND NCR은 1건(멱등)", async () => {
  const before = ok(await call("qms.engineer", "GET", "nonconformances"), "before").filter((n) => n.inspectionLotId === lot1.id).length;
  const m = await measure(lot1, "DIM", "14.5");
  assert.ok(m.spcSignal);
  assert.equal(m.spcSignal.nonconformanceId, trendNcrId);
  assert.equal(ok(await call("qms.engineer", "GET", "nonconformances"), "after").filter((n) => n.inspectionLotId === lot1.id).length, before);
});

await step("X̄-R GATE: 부분군 10개 안정, 11번째 이탈 부분군 완성 시 신호, 미확인이면 Lot 완료 409", async () => {
  for (let i = 0; i < 50; i++) {
    const m = await measure(lot1, "GAP", (5 + NOISE[(i * 7) % 20] * 0.05 + NOISE[Math.floor(i / 5) % 20] * 0.01).toFixed(4));
    assert.equal(m.spcSignal, null, `stable GAP #${i}`);
  }
  for (let i = 0; i < 4; i++) assert.equal((await measure(lot1, "GAP", "8")).spcSignal, null, "incomplete subgroup is not evaluated");
  const m = await measure(lot1, "GAP", "8");
  gateSignal = m.spcSignal;
  assert.ok(gateSignal);
  assert.equal(gateSignal.chart, "XBAR_R");
  assert.equal(gateSignal.action, "GATE");
  assert.equal(gateSignal.nonconformanceId, null);
  const blocked = await call("qms.inspector", "POST", `inspection-lots/${lot1.id}/complete`, { body: {}, version: lot1.version });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.detail ?? blocked.body.title, /SPC/);
});

await step("신호 확인: inspector 403, 버전 불일치 409, engineer 확인 후 재확인 409", async () => {
  const body = { note: "지그 교체 직후 셋업 불량, 재셋업 완료" };
  assert.equal((await call("qms.inspector", "POST", `spc-signals/${gateSignal.id}/acknowledge`, { body, version: gateSignal.version })).status, 403);
  assert.equal((await call("qms.engineer", "POST", `spc-signals/${gateSignal.id}/acknowledge`, { body, version: gateSignal.version + 5 })).status, 409);
  const done = ok(await call("qms.engineer", "POST", `spc-signals/${gateSignal.id}/acknowledge`, { body, version: gateSignal.version }), "ack");
  assert.equal(done.status, "ACKNOWLEDGED");
  assert.equal(done.acknowledgementNote, body.note);
  assert.equal((await call("qms.engineer", "POST", `spc-signals/${gateSignal.id}/acknowledge`, { body, version: done.version })).status, 409);
  assert.equal((await call("qms.engineer", "POST", `spc-signals/${crypto.randomUUID()}/acknowledge`, { body, version: 1 })).status, 404);
});

await step("확인 후 Lot 완료 가능(규격 이탈로 FAIL), 두 번째 Lot은 PASS", async () => {
  const done = ok(await call("qms.inspector", "POST", `inspection-lots/${lot1.id}/complete`, { body: {}, version: lot1.version }), "complete L1");
  assert.equal(done.decision, "FAIL");
  lot2 = await newLot("L2");
  await measure(lot2, "DIM", "10.02");
  assert.equal(ok(await call("qms.inspector", "POST", `inspection-lots/${lot2.id}/complete`, { body: {}, version: lot2.version }), "complete L2").decision, "PASS");
});

await step("신호 목록: Lot 필터 3건, OPEN 필터 2건(DIM), viewer 확인 403", async () => {
  const all = ok(await call("qms.viewer", "GET", `spc-signals?inspectionLotId=${lot1.id}`), "signals");
  assert.equal(all.length, 3);
  const open = ok(await call("qms.viewer", "GET", `spc-signals?inspectionLotId=${lot1.id}&status=OPEN`), "open");
  assert.deepEqual(open.map((s) => s.characteristicCode), ["DIM", "DIM"]);
  assert.equal((await call("qms.viewer", "POST", `spc-signals/${open[0].id}/acknowledge`, { body: { note: "x" }, version: open[0].version })).status, 403);
});

await step("계량형 관리도: I-MR 23점·한계·Cpk, X̄-R 11 부분군·R 관리도", async () => {
  const imr = ok(await call("qms.viewer", "GET", `spc/variable-chart?specificationCode=${CODE}&characteristicCode=DIM`), "imr");
  assert.equal(imr.chart, "IMR");
  assert.equal(imr.points.length, 23);
  assert.ok(imr.rulesEvaluated);
  assert.ok(imr.limits.ucl > imr.limits.center && imr.limits.center > imr.limits.lcl);
  assert.ok(imr.points.at(-3).rules.includes(1));
  assert.equal(imr.capability.n, 23);
  assert.ok(imr.capability.cpk < 1, "out-of-spec points must pull Cpk below 1");
  const xbar = ok(await call("qms.viewer", "GET", `spc/variable-chart?specificationCode=${CODE}&characteristicCode=GAP`), "xbar");
  assert.equal(xbar.chart, "XBAR_R");
  assert.equal(xbar.subgroupSize, 5);
  assert.equal(xbar.points.length, 11);
  assert.ok(xbar.spreadLimits.ucl >= xbar.spreadLimits.center);
  assert.ok(xbar.points.at(-1).rules.includes(1));
  assert.equal((await call("qms.viewer", "GET", `spc/variable-chart?specificationCode=${CODE}&characteristicCode=NOPE`)).status, 404);
});

await step("계수형 관리도: P = 불합격 Lot 비율 0.5, C = Lot들의 NCR 수", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const p = ok(await call("qms.viewer", "GET", `spc/attribute-chart?specificationCode=${CODE}&type=P&bucket=day&from=${today}&to=${today}`), "p");
  assert.equal(p.lots, 2);
  assert.equal(p.points.length, 1);
  assert.equal(p.points[0].value, 0.5);
  const c = ok(await call("qms.viewer", "GET", `spc/attribute-chart?specificationCode=${CODE}&type=C&bucket=day&from=${today}&to=${today}`), "c");
  assert.equal(c.points[0].count, 2, "TREND NCR + inspection FAIL NCR");
  assert.equal((await call("qms.viewer", "GET", `spc/attribute-chart?specificationCode=${CODE}&type=X`)).status, 400);
});

await step("입력 무결성: 규격 역전 422, 지수·초과 자릿수 400, 측정 시각 범위 422, 정정 대상 검증", async () => {
  const bad = { code: `${CODE}-BAD`, revision: "A", inspectionType: "IN_PROCESS", productId, effectiveFrom: new Date().toISOString(), characteristics: [{ ...characteristics[0], lowerSpecLimit: "11", upperSpecLimit: "10" }] };
  assert.equal((await call("qms.engineer", "POST", "inspection-specifications", { body: bad })).status, 422);
  const lot3 = await newLot("L3");
  const send = (body) => call("qms.inspector", "POST", `inspection-lots/${lot3.id}/measurements`, { body: { characteristicCode: "DIM", measuredAt: new Date().toISOString(), ...body }, version: lot3.version });
  assert.equal((await send({ numericValue: "1e5" })).status, 400);
  assert.equal((await send({ numericValue: "123456789012345" })).status, 400);
  assert.equal((await send({ numericValue: "10", measuredAt: "2000-01-01T00:00:00Z" })).status, 422, "past measuredAt");
  assert.equal((await send({ numericValue: "10", measuredAt: new Date(Date.now() + 3_600_000).toISOString() })).status, 422, "future measuredAt");
  const first = await measure(lot3, "DIM", "10.01");
  const lot1Measurement = ok(await call("qms.viewer", "GET", `inspection-lots/${lot1.id}`), "lot1").measurements[0];
  assert.equal((await send({ numericValue: "10", correctsMeasurementId: lot1Measurement.id, correctionReason: "다른 Lot" })).status, 422, "cross-lot correction");
  ok(await send({ numericValue: "10.02", correctsMeasurementId: first.id, correctionReason: "오기" }), "correct");
  lot3.version += 1;
  assert.equal((await send({ numericValue: "10.03", correctsMeasurementId: first.id, correctionReason: "재정정" })).status, 409, "double correction");

  // 같은 버전으로 측정과 완료를 동시에 보내면 하나만 성공한다(트랜잭션 안 행 잠금·버전 재확인).
  const results = await Promise.all([send({ numericValue: "10.01" }), call("qms.inspector", "POST", `inspection-lots/${lot3.id}/complete`, { body: {}, version: lot3.version })]);
  assert.deepEqual(results.map((r) => r.status < 300).sort(), [false, true], JSON.stringify(results.map((r) => r.status)));
  assert.ok(results.some((r) => r.status === 409));
});

await step("직무분리: 측정자는 자기 측정의 SPC 신호를 확인할 수 없다(403), 다른 엔지니어는 확인", async () => {
  const created = ok(await call("qms.lineengineer", "POST", "inspection-lots", { body: { inspectionType: "IN_PROCESS", productId, lotNo: `L4-${run}`, quantity: "50", sourceReference: { sourceSystem: "MES", referenceType: "WO", referenceId: `WO-${run}-L4` } } }), "lot4");
  const lot4 = ok(await call("qms.lineengineer", "POST", `inspection-lots/${created.id}/start`, { body: { comment: "시작" }, version: created.version }), "start4");
  const m = ok(await call("qms.lineengineer", "POST", `inspection-lots/${lot4.id}/measurements`, { body: { characteristicCode: "DIM", numericValue: "14", measuredAt: new Date().toISOString() }, version: lot4.version }), "outlier");
  assert.ok(m.spcSignal, "signal");
  assert.equal((await call("qms.lineengineer", "POST", `spc-signals/${m.spcSignal.id}/acknowledge`, { body: { note: "본인" }, version: m.spcSignal.version })).status, 403);
  ok(await call("qms.engineer", "POST", `spc-signals/${m.spcSignal.id}/acknowledge`, { body: { note: "셋업 확인" }, version: m.spcSignal.version }), "ack by other engineer");
});

console.log(`\nSPC E2E PASS ${passed}`);
