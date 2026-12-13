// AX-PLM G1 골격이 승인된 인프라 경계만 구현했는지 정적으로 검증한다.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

test("Prisma schema retains the four G1 infrastructure models in plm", async () => {
  const schema = await read("prisma/schema.prisma");
  const models = [...schema.matchAll(/^model\s+(\w+)/gm)].map((match) => match[1]);
  for (const model of ["Outbox", "ProcessedEvent", "IdempotencyRecord", "AuditLog"]) assert.ok(models.includes(model));
  assert.match(schema, /output\s+=\s+"\.\.\/node_modules\/\.prisma-plm\/client"/);
  assert.ok((schema.match(/@db\.Timestamptz\(3\)/g) ?? []).length >= 7);
});

test("PLM Prisma Client is isolated from the monorepo shared client", async () => {
  const files = [
    "src/prisma/prisma.service.ts",
    "src/common/audit.service.ts",
    "src/common/event-publisher.service.ts",
    "src/common/idempotency.interceptor.ts",
  ];
  for (const file of files) {
    const source = await read(file);
    assert.doesNotMatch(source, /from "@prisma\/client"/);
    assert.match(source, /from "\.\.\/\.\.\/node_modules\/\.prisma-plm\/client"/);
  }
});

test("SQL migration matches G1 infrastructure and enforces state constraints", async () => {
  const migration = await read("db/migrations/001_plm_infrastructure.sql");
  for (const table of ["outbox", "processed_events", "idempotency_records", "audit_logs"]) {
    assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS plm\\.${table}`));
  }
  assert.match(migration, /state IN \('PENDING', 'COMPLETED'\)/);
  assert.match(migration, /CHECK \(attempts >= 0\)/);
});

test("application retains G1 infrastructure and adds approved Product, Structure and EngineeringChange modules", async () => {
  const app = await read("src/app.module.ts");
  assert.match(app, /PlmAuthGuard/);
  assert.match(app, /IdempotencyInterceptor/);
  assert.match(app, /ProblemDetailsFilter/);
  assert.match(app, /HealthController/);
  assert.match(app, /ProductsModule/);
  assert.match(app, /StructuresModule/);
  assert.match(app, /EngineeringChangeModule/);
  assert.match(app, /EngineeringDocumentsModule/);
  assert.match(app, /ComplianceModule/);
});

test("OIDC production safety and PLM role boundary are explicit", async () => {
  const config = await read("src/config/app-config.ts");
  const guard = await read("src/auth/plm-auth.guard.ts");
  assert.match(config, /AUTH_MODE=dual is forbidden in production/);
  assert.match(config, /MDM relay configuration is required in production/);
  assert.match(guard, /hasRoleAtLeast\(request\.claims, "plm", minimum\)/);
});

test("outbox is PLM sourced and limits development HTTP delivery to Revision Released", async () => {
  const publisher = await read("src/common/event-publisher.service.ts");
  const relay = await read("src/common/outbox-relay.service.ts");
  assert.match(publisher, /source: "\/domains\/plm"/);
  assert.match(relay, /waiting for the approved broker adapter/);
  assert.match(relay, /PLM_EVENT_TYPES\.REVISION_RELEASED/);
  assert.match(relay, /publishedAt:\s*new Date/);
  assert.match(relay, /fetch\(/);
});

test("source tree contains only G1 infrastructure and approved G2 modules", async () => {
  const entries = await readdir(new URL("src/", root), { withFileTypes: true });
  const directories = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.deepEqual(
    directories.sort(),
    ["auth", "changes", "common", "compliance", "config", "documents", "integration", "prisma", "products", "structures"],
  );
});
