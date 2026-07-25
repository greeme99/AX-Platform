// CRM G1~G3 플랫폼 경계와 공개 API·Mock/Shadow 통합 연결을 정적으로 검증한다.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url); const read = (path) => readFile(new URL(path, root), "utf8");

test("CRM Prisma client and schema are isolated", async () => {
  const schema = await read("prisma/schema.prisma");
  assert.match(schema, /schemas\s+= \["crm"\]/); assert.match(schema, /\.prisma-crm\/client/);
  for (const model of ["Lead", "Contact", "Opportunity", "Interaction", "ServiceRequest", "CustomerClaim", "AccountProjection", "ExternalReferenceProjection", "TimelineEntry", "Insight", "Outbox", "ProcessedEvent", "IdempotencyRecord", "AuditLog"]) assert.match(schema, new RegExp(`model ${model}`));
  assert.doesNotMatch(schema, /model Customer\b/); assert.doesNotMatch(schema, /model SalesOrder\b/); assert.doesNotMatch(schema, /model Nonconformance\b/); assert.doesNotMatch(schema, /model Capa\b/);
});

test("all 34 approved public operations are represented", async () => {
  const controller = await read("src/crm/crm.controller.ts"); const decorators = [...controller.matchAll(/@(Get|Post|Patch)\("([^\"]+)"\)/g)];
  assert.equal(decorators.length, 34);
  for (const route of ["leads", "opportunities", "contacts", "interactions", "accounts/:erpCustomerId/timeline", "service-requests", "customer-claims", "insights"]) assert.match(controller, new RegExp(route.replaceAll("/", "\\/")));
});

test("security, idempotency, audit and company boundary are explicit", async () => {
  const app = await read("src/app.module.ts"); const auth = await read("src/auth/crm-auth.ts"); const common = await read("src/common/platform.ts");
  assert.match(app, /CrmAuthGuard/); assert.match(app, /IdempotencyInterceptor/); assert.match(app, /ProblemDetailsFilter/);
  assert.match(auth, /companyCode/); assert.match(auth, /crm:sales-manager/); assert.match(auth, /crm:quality-liaison/);
  assert.match(common, /application\/problem\+json/); assert.match(common, /Idempotency-Key required/); assert.match(common, /source: "\/domains\/crm"/);
});

test("G3 integration is shadow-only and preserves external ownership", async () => {
  const config = await read("src/config/app-config.ts"); const integration = await read("src/integration/integration.service.ts");
  assert.match(config, /OUTBOX_TRANSPORT must be log or shadow/); assert.match(config, /AI_MODE must be disabled or mock/);
  assert.match(integration, /liveExternalDelivery: false/); assert.doesNotMatch(integration, /fetch\(/); assert.doesNotMatch(integration, /axios|kafka|nats|redis/);
  assert.match(integration, /Event ID payload conflict/); assert.match(integration, /sourceVersion/); assert.match(integration, /Shipment Instruction correlation missing/);
});

test("every TypeScript source starts with a Korean role header", async () => {
  const dirs = ["auth", "common", "config", "crm", "integration", "prisma"];
  for (const dir of dirs) for (const file of await readdir(new URL(`src/${dir}/`, root))) if (file.endsWith(".ts")) assert.match(await read(`src/${dir}/${file}`), /^\/\/ .*[가-힣]/);
  for (const file of ["src/app.module.ts", "src/health.controller.ts", "src/main.ts"]) assert.match(await read(file), /^\/\/ .*[가-힣]/);
});
