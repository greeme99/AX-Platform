// QMS 연계 2단계(REQ-QP-001 R2·R3·R6) 조회 및 Product OBSOLETE 참조 검사 정책을 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { ProductStatus, RevisionStatus } from "../node_modules/.prisma-plm/client/index.js";
import { ProductsService } from "../dist/products/products.service.js";
import { RevisionsService } from "../dist/products/revisions.service.js";

const ctx = { actorId: "qms-viewer", companyCode: "1000", roles: ["plm:viewer"] };

test("R3 filters Product Revisions by status and asOf effective date", async () => {
  let capturedWhere = null;
  const prisma = {
    product: { findFirst: async () => ({ id: "p-1", companyCode: "1000" }) },
    itemRevision: {
      findMany: async ({ where }) => {
        capturedWhere = where;
        return [{ id: "rev-1", revisionCode: "B", status: RevisionStatus.RELEASED }];
      },
    },
  };
  const service = new RevisionsService(prisma, { record: async () => {} }, { enqueue: async () => {} });
  const rows = await service.list("p-1", ctx, { status: RevisionStatus.RELEASED, asOf: "2026-12-06" });

  assert.equal(rows.length, 1);
  assert.equal(capturedWhere.productId, "p-1");
  assert.equal(capturedWhere.status, RevisionStatus.RELEASED);
  assert.equal(capturedWhere.effectiveFrom.lte.toISOString(), "2026-12-06T00:00:00.000Z");
  assert.deepEqual(capturedWhere.OR, [
    { effectiveTo: null },
    { effectiveTo: { gte: new Date("2026-12-06T00:00:00.000Z") } },
  ]);
});

test("R3 rejects calendar-invalid asOf date with 400", async () => {
  const prisma = {
    product: { findFirst: async () => ({ id: "p-1", companyCode: "1000" }) },
    itemRevision: { findMany: async () => [] },
  };
  const service = new RevisionsService(prisma, { record: async () => {} }, { enqueue: async () => {} });
  await assert.rejects(
    service.list("p-1", ctx, { asOf: "2026-02-31" }),
    (error) => error.problem?.status === 400,
  );
});

test("R6 filters Products by productGroup within caller company", async () => {
  let capturedWhere = null;
  const prisma = {
    product: {
      findMany: async ({ where }) => {
        capturedWhere = where;
        return [];
      },
      count: async () => 0,
    },
  };
  const service = new ProductsService(prisma, { record: async () => {} });
  await service.list(ctx, { productGroup: "PCB-CTRL", page: 1, size: 20 });

  assert.equal(capturedWhere.companyCode, "1000");
  assert.equal(capturedWhere.productGroup, "PCB-CTRL");
});

test("R2 blocks Product OBSOLETE when referenced by active EBOM or open Engineering Change", async () => {
  const current = {
    id: "p-1",
    companyCode: "1000",
    status: ProductStatus.ACTIVE,
    version: 2,
  };
  const basePrisma = {
    product: { findFirst: async () => current },
    itemRevision: { findMany: async () => [{ id: "rev-1" }] },
  };

  const withBom = new ProductsService(
    {
      ...basePrisma,
      productStructureLine: { findFirst: async () => ({ id: "line-1" }) },
      changeImpact: { findFirst: async () => null },
    },
    { record: async () => {} },
  );
  await assert.rejects(
    withBom.update("p-1", 2, { status: ProductStatus.OBSOLETE }, ctx),
    /active EBOM/,
  );

  const withOpenChange = new ProductsService(
    {
      ...basePrisma,
      productStructureLine: { findFirst: async () => null },
      changeImpact: { findFirst: async () => ({ id: "imp-1" }) },
    },
    { record: async () => {} },
  );
  await assert.rejects(
    withOpenChange.update("p-1", 2, { status: ProductStatus.OBSOLETE }, ctx),
    /open Engineering Change/,
  );
});
