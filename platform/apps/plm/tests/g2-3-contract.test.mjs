// G2-3 Engineering Change Schema·Migration·API·Event·역할 경계가 승인 계약과 일치하는지 검증한다.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const appRoot = new URL("../", import.meta.url);
const workspaceRoot = new URL("../../../../../", import.meta.url);
const readApp = (path) => readFile(new URL(path, appRoot), "utf8");

test("EngineeringChange models preserve company uniqueness, snapshots and actions in plm schema", async () => {
  const schema = await readApp("prisma/schema.prisma");
  assert.match(schema, /model EngineeringChange \{/);
  assert.match(schema, /@@unique\(\[companyCode, changeNo\]\)/);
  assert.match(schema, /model ChangeImpact \{/);
  assert.match(schema, /model ChangeAction \{/);
  for (const field of ["parentEcrId", "requestedBy", "approvedBy", "completedBy"]) {
    assert.match(schema, new RegExp(`\\b${field}\\b`));
  }
});

test("G2-3 migration creates engineering_changes, change_impacts and change_actions tables", async () => {
  const migration = await readApp("db/migrations/006_engineering_change.sql");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS plm\.engineering_changes/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS plm\.change_impacts/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS plm\.change_actions/);
  assert.match(migration, /UNIQUE \(company_code, change_no\)/);
});

test("OpenAPI exposes G2-3 ECR/ECO operations and QMS R3/R6 query parameters", async () => {
  const contract = await readFile(new URL("AX-PLM/domains/core/contracts/openapi.yaml", workspaceRoot), "utf8");
  for (const op of [
    "listEngineeringChanges",
    "createEngineeringChange",
    "submitEngineeringChange",
    "addChangeImpact",
    "addChangeAction",
    "updateChangeAction",
    "approveEngineeringChange",
    "rejectEngineeringChange",
    "convertEcrToEco",
    "startEngineeringChangeImplementation",
    "completeEngineeringChange",
  ]) {
    assert.match(contract, new RegExp(`operationId: ${op}`));
  }
  assert.match(contract, /name: asOf,/);
  assert.match(contract, /name: productGroup,/);
});

test("EngineeringChangesController binds exact Engineer, Reviewer and Approver roles", async () => {
  const controller = await readApp("src/changes/engineering-changes.controller.ts");
  assert.match(controller, /RequireBusinessRole\("plm:engineer"\)/);
  assert.match(controller, /RequireBusinessRole\("plm:engineer", "plm:reviewer"\)/);
  assert.match(controller, /RequireBusinessRole\("plm:approver"\)/);
});

test("EngineeringChangesService emits only central catalog PLM events", async () => {
  const service = await readApp("src/changes/engineering-changes.service.ts");
  assert.match(service, /PLM_EVENT_TYPES\.ENGINEERING_CHANGE_APPROVED/);
  assert.match(service, /PLM_EVENT_TYPES\.ENGINEERING_CHANGE_COMPLETED/);
  assert.match(service, /PLM_EVENT_TYPES\.REVISION_RELEASED/);
  assert.doesNotMatch(service, /com\.ax\.mdm\./);
});
