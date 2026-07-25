// G2-2 EBOM Schema·Migration·API·Event 연계가 승인 결정과 일치하는지 검증한다.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const appRoot = new URL("../", import.meta.url);
const workspaceRoot = new URL("../../../../../", import.meta.url);
const readApp = (path) => readFile(new URL(path, appRoot), "utf8");

test("ProductStructure models preserve decimal, evidence and relational boundaries", async () => {
  const schema = await readApp("prisma/schema.prisma");
  assert.match(schema, /model ProductStructure \{/);
  assert.match(schema, /@@unique\(\[parentRevisionId, structureVersion\]\)/);
  assert.match(schema, /model ProductStructureLine \{/);
  assert.match(schema, /quantity\s+Decimal\s+@db\.Decimal\(15, 6\)/);
  assert.match(schema, /scrapRate\s+Decimal.*@db\.Decimal\(5, 4\)/);
  for (const field of ["submittedBy", "reviewedBy", "reviewedAt", "releasedBy", "previousStructureId"]) {
    assert.match(schema, new RegExp(`\\b${field}\\b`));
  }
});

test("G2-2 migration enforces line and one-Released-Structure constraints", async () => {
  const migration = await readApp("db/migrations/003_product_structure.sql");
  assert.match(migration, /CREATE TABLE plm\.product_structures/);
  assert.match(migration, /CREATE TABLE plm\.product_structure_lines/);
  assert.match(migration, /UNIQUE \(parent_revision_id, structure_version\)/);
  assert.match(migration, /UNIQUE \(structure_id, sequence\)/);
  assert.match(migration, /WHERE status = 'RELEASED'/);
  assert.match(migration, /quantity decimal\(15, 6\).*CHECK \(quantity > 0\)/);
  assert.match(migration, /scrap_rate decimal\(5, 4\).*scrap_rate <= 1/);
});

test("OpenAPI exposes approved Structure lifecycle and Product where-used identifier", async () => {
  const contract = await readFile(new URL("AX-PLM/domains/core/contracts/openapi.yaml", workspaceRoot), "utf8");
  assert.match(contract, /\/structures\/\{id\}\/submit:/);
  assert.match(contract, /operationId: submitStructure/);
  assert.match(contract, /\/structures\/\{id\}\/review:/);
  assert.match(contract, /operationId: reviewStructure/);
  assert.match(contract, /\/products\/\{id\}\/where-used:/);
  assert.doesNotMatch(contract, /\/structures\/\{id\}\/where-used:/);
});

test("Structure controllers bind exact Engineer, Reviewer and Approver roles", async () => {
  const controller = await readApp("src/structures/structures.controller.ts");
  assert.match(controller, /RequireBusinessRole\("plm:engineer"\)/);
  assert.match(controller, /RequireBusinessRole\("plm:reviewer"\)/);
  assert.match(controller, /RequireBusinessRole\("plm:approver"\)/);
});

test("Revision Release requires one Released Structure without publishing an MDM-owned BOM event", async () => {
  const service = await readApp("src/products/revisions.service.ts");
  assert.match(service, /activeStructures\.length !== 1 \|\| releasedStructures\.length !== 1/);
  assert.doesNotMatch(service, /PLM_EVENT_TYPES\.BOM_RELEASED|structureEventPayload/);
});
