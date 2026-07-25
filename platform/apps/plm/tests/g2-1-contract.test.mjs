// G2-1 Schema·Migration·API·역할 경계가 승인 계약과 일치하는지 검증한다.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const appRoot = new URL("../", import.meta.url);
const workspaceRoot = new URL("../../../../../", import.meta.url);
const readApp = (path) => readFile(new URL(path, appRoot), "utf8");

test("Product and ItemRevision models carry company, uniqueness and review evidence", async () => {
  const schema = await readApp("prisma/schema.prisma");
  assert.match(schema, /model Product \{/);
  assert.match(schema, /@@unique\(\[companyCode, productCode\]\)/);
  assert.match(schema, /model ItemRevision \{/);
  assert.match(schema, /@@unique\(\[productId, revisionCode\]\)/);
  for (const field of ["submittedBy", "reviewedBy", "reviewedAt", "reviewComment", "releasedBy"]) {
    assert.match(schema, new RegExp(`\\b${field}\\b`));
  }
});

test("G2-1 migration creates only Product and Revision business tables", async () => {
  const migration = await readApp("db/migrations/002_product_revision.sql");
  assert.match(migration, /CREATE TABLE plm\.products/);
  assert.match(migration, /CREATE TABLE plm\.item_revisions/);
  assert.doesNotMatch(migration, /product_structures|engineering_changes|engineering_documents/);
});

test("OpenAPI includes the approved Reviewer evidence operation", async () => {
  const contract = await readFile(new URL("AX-PLM/domains/core/contracts/openapi.yaml", workspaceRoot), "utf8");
  assert.match(contract, /\/revisions\/\{id\}\/review:/);
  assert.match(contract, /operationId: reviewRevision/);
  assert.match(contract, /reviewedBy:/);
  assert.match(contract, /ReviewCommand:/);
});

test("controllers bind exact Engineer, Reviewer and Approver roles", async () => {
  const products = await readApp("src/products/products.controller.ts");
  const revisions = await readApp("src/products/revisions.controller.ts");
  assert.match(products, /RequireBusinessRole\("plm:engineer"\)/);
  assert.match(revisions, /RequireBusinessRole\("plm:reviewer"\)/);
  assert.match(revisions, /RequireBusinessRole\("plm:approver"\)/);
});

test("Release service writes Revision, Product, Audit and the registered PLM event in one transaction", async () => {
  const service = await readApp("src/products/revisions.service.ts");
  assert.match(service, /return this\.prisma\.\$transaction/);
  assert.match(service, /action: "REVISION_RELEASED"/);
  assert.match(service, /action: "REVISION_SUPERSEDED"/);
  assert.match(service, /action: "PRODUCT_CURRENT_REVISION_CHANGED"/);
  assert.match(service, /PLM_EVENT_TYPES\.REVISION_RELEASED/);
  assert.doesNotMatch(service, /PLM_EVENT_TYPES\.(ITEM_CREATED|ITEM_UPDATED|ITEM_DEACTIVATED|BOM_RELEASED)/);
  assert.match(service, /status: RevisionStatus\.SUPERSEDED/);
  assert.match(service, /currentRevisionId: id/);
});

test("PLM event publishing uses the central catalog and never emits MDM-owned event types", async () => {
  const publisher = await readApp("src/common/event-publisher.service.ts");
  const products = await readApp("src/products/products.service.ts");
  assert.match(publisher, /from "@ax\/event-schema"/);
  assert.doesNotMatch(`${publisher}\n${products}`, /com\.ax\.mdm\.|ITEM_CREATED|ITEM_UPDATED|ITEM_DEACTIVATED|BOM_RELEASED/);
});

test("idempotency hash includes optimistic concurrency input", async () => {
  const interceptor = await readApp("src/common/idempotency.interceptor.ts");
  assert.match(interceptor, /ifMatchVersion: request\.header\("If-Match-Version"\)/);
  assert.match(interceptor, /Idempotency-Key exceeds 128 characters/);
});
