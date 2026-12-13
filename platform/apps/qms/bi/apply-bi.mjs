// P11 BI 적용: bi/qms-bi.sql(멱등) 적용 + 회사별 로그인 롤 qms_ro_<회사> 생성/갱신 + 회사 매핑 upsert (DEC-QMS-WEB-037).
// 실행(apps/qms에서): QMS_BI_ROLES="1000,3000" QMS_BI_PASSWORD_1000=... QMS_BI_PASSWORD_3000=... DATABASE_URL=<qms 소유자> node bi/apply-bi.mjs
// 비밀번호는 env로만 받고 로그·출력·파일에 남기지 않는다. 비밀번호가 없는 회사는 건너뛰고 경고한다.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
// 생성된 Prisma 클라이언트(schema.prisma의 output 경로). 신규 의존성 없음.
const { PrismaClient } = require("../node_modules/.prisma-qms/client");

const url = process.env.QMS_BI_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL(또는 QMS_BI_DATABASE_URL)이 필요합니다."); process.exit(2); }
const companies = (process.env.QMS_BI_ROLES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
for (const c of companies) if (!/^[A-Za-z0-9_]{1,32}$/.test(c)) { console.error(`잘못된 회사 코드: ${JSON.stringify(c)} (^[A-Za-z0-9_]{1,32}$)`); process.exit(2); }

// SQL 파일을 문장 단위로 나눈다(전체 줄 주석 제거, $$ 블록 안의 ;는 무시). 준비된 문장은 한 번에 한 문장만 실행되기 때문.
function statements(sql) {
  const out = []; let buf = []; let inDollar = false;
  for (const line of sql.split(/\r?\n/)) {
    if (!inDollar && line.trim().startsWith("--")) continue;
    buf.push(line);
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) inDollar = !inDollar;
    if (!inDollar && line.trimEnd().endsWith(";")) { out.push(buf.join("\n")); buf = []; }
  }
  if (buf.join("").trim()) out.push(buf.join("\n"));
  return out.filter((s) => s.trim());
}
const ident = (name) => `"${name.replaceAll('"', '""')}"`;
const literal = (value) => `'${value.replaceAll("'", "''")}'`;

const prisma = new PrismaClient({ datasources: { db: { url } }, log: [] });
try {
  await prisma.$transaction(async (tx) => {
    for (const stmt of statements(readFileSync(new URL("./qms-bi.sql", import.meta.url), "utf8"))) await tx.$executeRawUnsafe(stmt);
  }, { timeout: 120_000, maxWait: 120_000 });
  console.log("qms-bi.sql 적용 완료");
  for (const company of companies) {
    const password = process.env[`QMS_BI_PASSWORD_${company}`];
    if (!password) { console.warn(`경고: QMS_BI_PASSWORD_${company} 없음 — 롤 qms_ro_${company} 건너뜀`); continue; }
    const role = `qms_ro_${company}`;
    try {
      const exists = (await prisma.$queryRawUnsafe("SELECT 1 AS x FROM pg_roles WHERE rolname = $1", role)).length > 0;
      await prisma.$executeRawUnsafe(exists
        ? `ALTER ROLE ${ident(role)} LOGIN PASSWORD ${literal(password)}`
        : `CREATE ROLE ${ident(role)} LOGIN PASSWORD ${literal(password)} IN ROLE qms_readonly`);
      if (exists) await prisma.$executeRawUnsafe(`GRANT qms_readonly TO ${ident(role)}`);
      await prisma.$executeRawUnsafe("INSERT INTO qms_bi.role_company (role_name, company_code) VALUES ($1, $2) ON CONFLICT (role_name) DO UPDATE SET company_code = EXCLUDED.company_code", role, company);
      console.log(`${role} ${exists ? "비밀번호 갱신" : "생성"} → 회사 ${company}`);
    } catch (e) {
      // 오류 메시지에 SQL(비밀번호)이 섞이지 않게 비밀번호를 가리고 첫 줄만 출력한다.
      console.error(`${role} 실패: ${String(e.message).replaceAll(password, "***").trim().split("\n").pop()}`);
      process.exitCode = 1;
    }
  }
} catch (e) {
  console.error(`적용 실패: ${String(e.message).trim().split("\n").pop()}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
