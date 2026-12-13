// 사용자명 디렉터리·고객·협력사 열람 범위(DEC-QMS-WEB-031)와 PLM 제품 마스터 연계(DEC-QMS-WEB-032)를 실 PostgreSQL·OIDC 모드 API와 Mock PLM으로 검증한다. 실행 방법은 tests/e2e/README.md.
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = process.env.QMS_API ?? "http://127.0.0.1:4071/api/v1";
const IDP = process.env.MOCK_IDP ?? "http://127.0.0.1:8081";
const PLM = process.env.MOCK_PLM ?? "http://127.0.0.1:4041";
const tokens = {};
const token = async (user) => (tokens[user] ??= (await (await fetch(`${IDP}/__token?user=${user}`)).json()).access_token);
async function call(user, method, path, { body, version } = {}) {
  const headers = { authorization: `Bearer ${await token(user)}` };
  if (body) headers["content-type"] = "application/json";
  if (method !== "GET") headers["idempotency-key"] = crypto.randomUUID();
  if (version !== undefined) headers["if-match-version"] = String(version);
  const res = await fetch(`${API}/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : await res.text() };
}
const ok = (r, label) => { assert.ok(r.status < 300, `${label}: HTTP ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const expect = async (status, promise, label) => { const r = await promise; assert.equal(r.status, status, `${label}: ${JSON.stringify(r.body)}`); return r.body; };
const detail = (b) => b.detail ?? JSON.stringify(b);
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

const run = Date.now().toString(36).toUpperCase();
const iso = (offset = 0) => new Date(Date.now() + offset).toISOString();
// Mock PLM 고정값(mock-plm.mjs). QMS는 PLM_SITE_IDS="1000=SITE-1000-A"로 띄운다.
const id = (n) => `0190f5f8-7c20-7000-8000-00000000${n}`;
const P = { active: id("a001"), obsolete: id("a002"), other: id("a003"), noRevision: id("a004"), noSite: id("a005"), missing: id("a0ff") };
const REV = { released: id("b001"), obsolete: id("b003"), superseded: id("b000"), otherPart: id("b002") };
const complaint = (no, productId) => call("qms.engineer", "POST", "complaints", { body: { complaintNo: `${no}-${run}`, customerCode: `CUST-${run}`, description: "제품 연계", severity: "MINOR", receivedAt: iso(), ...(productId ? { productId } : {}) } });
await fetch(`${PLM}/__down?on=0`);

await step("고객·협력사 열람 범위: 검사원 403, 조회자·엔지니어 200", async () => {
  for (const path of ["complaints", "scars", "supplier-scorecard"]) {
    await expect(403, call("qms.inspector", "GET", path), `inspector ${path}`);
    ok(await call("qms.viewer", "GET", path), `viewer ${path}`);
  }
});

await step("사용자명 디렉터리: 쓰기 시점 이름 기록, 같은 회사만, 형식 400", async () => {
  const c = ok(await complaint("REF1"), "complaint");
  const rows = ok(await call("qms.viewer", "GET", `actors?ids=${c.createdBy},unknown-actor`), "actors");
  assert.deepEqual(rows, [{ actorId: c.createdBy, displayName: "qms.engineer" }]);
  await expect(400, call("qms.viewer", "GET", "actors"), "no ids");
  await expect(400, call("qms.viewer", "GET", `actors?ids=${Array.from({ length: 101 }, (_, i) => `a${i}`).join(",")}`), "too many");
  await expect(400, call("qms.viewer", "GET", "actors?ids=bad%20id"), "bad id");
});

await step("PLM 제품 검증: 활성·신규 통과, 없음·타 사업장·사업장 없음·단종 422, 리비전 소속·상태 검사", async () => {
  const c = ok(await complaint("REF2", P.active), "active product");
  assert.equal(c.productId, P.active);
  ok(await complaint("REF2N", P.noRevision), "new part without revision");
  assert.match(detail(await expect(422, complaint("REF3", P.missing), "missing")), /not found in PLM/);
  assert.match(detail(await expect(422, complaint("REF4", P.other), "other site")), /not found in PLM/);
  assert.match(detail(await expect(422, complaint("REF4S", P.noSite), "no site")), /not found in PLM/);
  assert.match(detail(await expect(422, complaint("REF5", P.obsolete), "all revisions obsolete")), /obsolete/);
  const characteristics = [{ code: "T1", name: "두께", valueType: "NUMERIC", required: false, lowerSpecLimit: "1", upperSpecLimit: "2" }];
  const spec = (code, extra) => call("qms.engineer", "POST", "inspection-specifications", { body: { code: `${code}-${run}`, revision: "A", inspectionType: "FINAL", productId: P.active, effectiveFrom: iso(), characteristics, ...extra } });
  ok(await spec("REFS1", { productRevisionId: REV.released }), "spec with released revision");
  ok(await spec("REFS1S", { productRevisionId: REV.superseded }), "superseded revision allowed");
  assert.match(detail(await expect(422, spec("REFS1O", { productRevisionId: REV.obsolete }), "obsolete revision")), /obsolete/);
  assert.match(detail(await expect(422, spec("REFS2", { productRevisionId: REV.otherPart }), "revision of other part")), /does not belong/);
  assert.match(detail(await expect(422, spec("REFS3", { productRevisionId: crypto.randomUUID() }), "unknown revision")), /does not belong/);
  assert.match(detail(await expect(422, call("qms.inspector", "POST", "inspection-lots", { body: { inspectionType: "FINAL", productId: P.missing, lotNo: `REF-${run}`, quantity: "5", sourceReference: { sourceSystem: "MES", referenceType: "WO", referenceId: `WO-${run}` } } }), "lot missing product")), /not found in PLM/);
});

await step("PLM 조회 프록시: 이름·상태 표시, 검색 사업장 필터, 타 사업장 404, 검색어 2자", async () => {
  const p = ok(await call("qms.viewer", "GET", `plm/products/${P.active}`), "product");
  assert.deepEqual([p.productCode, p.productName, p.status, p.currentRevisionId], ["PCB-A100", "제어 보드 A100", "RELEASED", REV.released]);
  assert.equal(p.site_id, undefined, "proxy returns display fields only");
  assert.equal(ok(await call("qms.viewer", "GET", `plm/products/${P.noRevision}`), "new").status, "NO_REVISION");
  assert.equal(ok(await call("qms.viewer", "GET", `plm/products/${P.obsolete}`), "obsolete").status, "OBSOLETE");
  await expect(404, call("qms.viewer", "GET", `plm/products/${P.other}`), "other site hidden");
  const found = ok(await call("qms.viewer", "GET", "plm/products?q=PCB"), "search");
  assert.deepEqual(found.map((r) => r.productCode).sort(), ["PCB-A100", "PCB-NEW", "PCB-OLD"], "other site and no-site filtered");
  await expect(400, call("qms.viewer", "GET", "plm/products?q="), "empty q");
  await expect(400, call("qms.viewer", "GET", "plm/products?q=P"), "1-char q");
});

await step("PLM 장애: 쓰기 503(fail-closed), 캐시된 제품 표시는 유지", async () => {
  await fetch(`${PLM}/__down?on=1`);
  try {
    // 캐시에 없는 제품은 503, 캐시에 있는 활성 제품은 TTL 동안 통과·표시된다.
    await expect(503, complaint("REF6", "0190f5f8-7c20-7000-8000-00000000a0aa"), "uncached during outage");
    ok(await call("qms.viewer", "GET", `plm/products/${P.active}`), "cached display");
    await expect(503, call("qms.viewer", "GET", "plm/products?q=PCB"), "search not cached");
    ok(await complaint("REF7"), "no product needs no PLM");
  } finally { await fetch(`${PLM}/__down?on=0`); }
});

console.log(`\nREFERENCE E2E PASS ${passed}`);
