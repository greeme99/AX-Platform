// P11 BI 뷰·롤 권한 시험(DEC-QMS-WEB-037). 실행 방법은 tests/e2e/README.md.
// 시험용 비밀번호는 이 스크립트가 무작위로 만들어 bi/apply-bi.mjs에 env로만 넘긴다(출력·파일에 남기지 않음).
// API 서버는 필요 없고, DATABASE_URL(qms 소유자) 접속만 쓴다.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { PrismaClient } = require("../../node_modules/.prisma-qms/client");

const ADMIN_URL = process.env.DATABASE_URL;
assert.ok(ADMIN_URL, "DATABASE_URL(qms 소유자)이 필요합니다");
const APPLY = fileURLToPath(new URL("../../bi/apply-bi.mjs", import.meta.url));
const VIEWS = ["v_inspection_results", "v_nonconformances", "v_capas", "v_complaints", "v_supplier_quality", "v_quality_actions", "v_copq"];
const RAW_TABLES = ["inspection_lots", "nonconformances", "capas", "complaints", "scars", "quality_actions", "copq_entries", "audit_logs"];
// 사람 ID·자유 서술로 의심되는 컬럼명 패턴(뷰에 있으면 안 됨)
const FORBIDDEN = /(_by$|owner|actor|description|title|cause|note|reason|summary|history|responses|reviews|stages|assignee|email|password)/i;
const pw = () => crypto.randomBytes(18).toString("hex");
const PASS = { 1000: pw(), 3000: pw(), zz: pw() };

const roleUrl = (role, password) => { const u = new URL(ADMIN_URL); u.username = role; u.password = password; u.searchParams.set("connection_limit", "1"); return u.toString(); };
const client = (url) => new PrismaClient({ datasources: { db: { url } }, log: [] });
const admin = client(ADMIN_URL);
const ro = { 1000: client(roleUrl("qms_ro_1000", PASS[1000])), 3000: client(roleUrl("qms_ro_3000", PASS[3000])), zz: client(roleUrl("qms_ro_zz", PASS.zz)) };
const count = async (c, sql) => Number((await c.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${sql}`))[0].n);
// 권한 거부(42501)여야 한다. 메시지에 비밀번호가 없으므로 그대로 비교한다.
const denied = async (c, sql, label) => {
  try { await c.$queryRawUnsafe(sql); } catch (e) { assert.match(String(e.message), /permission denied|must be member|42501|cannot set/i, `${label}: ${e.message.split("\n").pop()}`); return; }
  assert.fail(`${label}: 거부되지 않음`);
};
let passed = 0;
async function step(label, fn) { await fn(); passed++; console.log(`  OK  ${label}`); }

try {
  await step("적용: 시험 롤 정리 후 apply-bi.mjs 실행(1000·3000), qms_ro_zz는 매핑 없이 생성", async () => {
    await Promise.all(Object.values(ro).map((c) => c.$disconnect()));
    await admin.$executeRawUnsafe("DROP ROLE IF EXISTS qms_ro_zz");
    const env = { ...process.env, QMS_BI_ROLES: "1000,3000", QMS_BI_PASSWORD_1000: PASS[1000], QMS_BI_PASSWORD_3000: PASS[3000] };
    const out = execFileSync(process.execPath, [APPLY], { env, encoding: "utf8", timeout: 600_000 });
    assert.ok(!out.includes(PASS[1000]) && !out.includes(PASS[3000]), "apply 출력에 비밀번호가 있음");
    assert.match(out, /qms_ro_1000/); assert.match(out, /qms_ro_3000/);
    // zz: 그룹 롤 상속만, role_company 매핑 없음
    await admin.$executeRawUnsafe(`CREATE ROLE qms_ro_zz LOGIN PASSWORD '${PASS.zz}' IN ROLE qms_readonly`);
    assert.equal(await count(admin, "qms_bi.role_company WHERE role_name = 'qms_ro_zz'"), 0);
    await Promise.all(Object.values(ro).map((c) => c.$connect())); // 접속 지연이 커서 병렬로 미리 연결
  });

  await step("멱등: apply-bi.mjs 재실행 후에도 매핑 2건·뷰 7종 유지, 비밀번호 없는 회사는 건너뜀 경고", async () => {
    const env = { ...process.env, QMS_BI_ROLES: "1000,3000,4000", QMS_BI_PASSWORD_1000: PASS[1000], QMS_BI_PASSWORD_3000: PASS[3000] };
    delete env.QMS_BI_PASSWORD_4000;
    const r = execFileSync(process.execPath, [APPLY], { env, encoding: "utf8", timeout: 600_000, stdio: ["ignore", "pipe", "pipe"] });
    assert.match(r, /비밀번호 갱신/);
    assert.equal(await count(admin, "qms_bi.role_company WHERE role_name IN ('qms_ro_1000','qms_ro_3000')"), 2);
    assert.equal(await count(admin, "pg_roles WHERE rolname = 'qms_ro_4000'"), 0);
    assert.equal(await count(admin, `information_schema.views WHERE table_schema = 'qms_bi' AND table_name IN (${VIEWS.map((v) => `'${v}'`).join(",")})`), VIEWS.length);
  });

  await step("컬럼: 뷰 7종에 사람 ID·자유 서술 컬럼 없음, 회사·월 축 존재", async () => {
    const cols = await admin.$queryRawUnsafe("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'qms_bi' AND table_name LIKE 'v\\_%'");
    for (const view of VIEWS) {
      const names = cols.filter((c) => c.table_name === view).map((c) => c.column_name);
      assert.ok(names.includes("company_code") && names.includes("month"), `${view}: 회사·월 컬럼`);
      for (const n of names) assert.ok(!FORBIDDEN.test(n), `${view}.${n} 금지 컬럼`);
    }
  });

  await step("조회: qms_ro_1000으로 뷰 7종 SELECT 성공", async () => {
    for (const v of VIEWS) await ro[1000].$queryRawUnsafe(`SELECT * FROM qms_bi.${v} LIMIT 1`);
  });

  const SOURCE = {
    v_inspection_results: "qms.inspection_lots", v_nonconformances: "qms.nonconformances", v_capas: "qms.capas",
    v_complaints: "qms.complaints", v_quality_actions: "qms.quality_actions", v_copq: "qms.copq_entries",
  };
  const expected = async (view, company) => view === "v_supplier_quality"
    ? await count(admin, `qms.inspection_lots WHERE company_code = '${company}' AND inspection_type = 'INCOMING' AND supplier_code IS NOT NULL`) + await count(admin, `qms.scars WHERE company_code = '${company}'`)
    : count(admin, `${SOURCE[view]} WHERE company_code = '${company}'`);
  let total1000 = 0;

  await step("격리: 1000 롤은 자기 회사 행만(원본 행 수와 일치·타사 0), 실데이터 ≥1", async () => {
    for (const v of VIEWS) {
      const n = await count(ro[1000], `qms_bi.${v}`);
      assert.equal(await count(ro[1000], `qms_bi.${v} WHERE company_code <> '1000'`), 0, `${v}: 타사 행`);
      assert.equal(n, await expected(v, "1000"), `${v}: 행 수`);
      total1000 += n;
    }
    assert.ok(total1000 >= 1, "1000 실데이터 없음");
    console.log(`      1000 뷰 행 합계 ${total1000}`);
  });

  await step("격리: 3000 롤은 3000 행만, 1000 행은 0", async () => {
    for (const v of VIEWS) {
      assert.equal(await count(ro[3000], `qms_bi.${v} WHERE company_code <> '3000'`), 0, `${v}: 타사 행`);
      assert.equal(await count(ro[3000], `qms_bi.${v}`), await expected(v, "3000"), `${v}: 행 수`);
    }
  });

  await step("거부: qms 원본 테이블 SELECT·스키마 접근·매핑표 SELECT 권한 거부", async () => {
    for (const t of RAW_TABLES) await denied(ro[1000], `SELECT 1 FROM qms.${t} LIMIT 1`, `qms.${t}`);
    await denied(ro[1000], `SELECT 1 FROM qms.outbox LIMIT 1`, "qms.outbox");
    await denied(ro[1000], "SELECT * FROM qms_bi.role_company", "role_company");
    await denied(ro[1000], "INSERT INTO qms_bi.role_company VALUES ('qms_ro_1000','3000')", "role_company INSERT");
    await denied(ro[1000], "DELETE FROM qms_bi.v_complaints", "뷰 쓰기(자동 갱신 가능 뷰)");
  });

  await step("우회 불가: set_config·SET·SET ROLE·SET SESSION AUTHORIZATION 시도 후에도 동일 행 수·거부 유지", async () => {
    const before = await count(ro[1000], "qms_bi.v_inspection_results");
    await ro[1000].$queryRawUnsafe("SELECT set_config('role', 'qms', false)").catch(() => {});
    await ro[1000].$queryRawUnsafe("SELECT set_config('session_authorization', 'qms', false)").catch(() => {});
    await ro[1000].$executeRawUnsafe("SET app.company_code = '3000'");
    await denied(ro[1000], "SET ROLE qms", "SET ROLE qms");
    await denied(ro[1000], "SET ROLE qms_ro_3000", "SET ROLE 타사 롤");
    await denied(ro[1000], "SET SESSION AUTHORIZATION qms_ro_3000", "SET SESSION AUTHORIZATION");
    await ro[1000].$executeRawUnsafe("SET ROLE qms_readonly"); // 그룹 롤로의 전환은 가능하나 session_user는 그대로
    assert.equal(await count(ro[1000], "qms_bi.v_inspection_results"), before);
    assert.equal(await count(ro[1000], "qms_bi.v_inspection_results WHERE company_code <> '1000'"), 0);
    await denied(ro[1000], "SELECT 1 FROM qms.nonconformances LIMIT 1", "SET 후 원본");
    await denied(ro[1000], "SELECT * FROM qms_bi.role_company", "SET 후 매핑표");
  });

  await step("매핑 없는 롤(qms_ro_zz): 뷰 7종 모두 0행, 원본·매핑표 거부", async () => {
    for (const v of VIEWS) assert.equal(await count(ro.zz, `qms_bi.${v}`), 0, `${v}: 매핑 없는 롤은 0행`);
    await denied(ro.zz, "SELECT 1 FROM qms.capas LIMIT 1", "zz 원본");
    await denied(ro.zz, "SELECT * FROM qms_bi.role_company", "zz 매핑표");
  });
} finally {
  await Promise.all(Object.values(ro).map((c) => c.$disconnect().catch(() => {})));
  // 매핑 없는 시험 롤은 남기지 않는다.
  await admin.$executeRawUnsafe("DROP ROLE IF EXISTS qms_ro_zz").catch((e) => console.error("qms_ro_zz DROP 실패:", String(e.message).split("\n").pop()));
  await admin.$disconnect();
}
console.log(`p11-bi-e2e: ${passed} steps passed`);
