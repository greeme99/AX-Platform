// Revision Release가 Supersede·Product Current·감사·Outbox를 함께 기록하는지 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { PLM_EVENT_TYPES } from "@ax/event-schema";
import { ProductStatus, ProductType, RevisionStatus } from "../node_modules/.prisma-plm/client/index.js";
import { RevisionsService } from "../dist/products/revisions.service.js";

test("releases reviewed Revision and records only the registered PLM event atomically", async () => {
  const effectiveFrom = new Date("2026-07-18T00:00:00.000Z");
  const reviewedAt = new Date("2026-07-18T01:00:00.000Z");
  const product = {
    id: "019b0000-0000-7000-8000-000000000001",
    companyCode: "AX",
    productCode: "P-100",
    productName: "Test Product",
    productNameEn: null,
    productType: ProductType.PRODUCT,
    productGroup: null,
    baseUom: "EA",
    status: ProductStatus.DRAFT,
    plantCode: null,
    currentRevisionId: null,
    version: 1,
    createdAt: new Date(),
    updatedAt: null,
  };
  const revision = {
    id: "019b0000-0000-7000-8000-000000000002",
    productId: product.id,
    revisionCode: "A",
    spec: null,
    drawingNo: null,
    status: RevisionStatus.IN_REVIEW,
    effectiveFrom,
    effectiveTo: null,
    createdBy: "engineer-1",
    submittedBy: "engineer-1",
    submittedAt: new Date(),
    reviewedBy: "reviewer-1",
    reviewedAt,
    reviewComment: "reviewed",
    releasedAt: null,
    releasedBy: null,
    supersedesRevisionId: null,
    changeId: null,
    version: 3,
    createdAt: new Date(),
    updatedAt: null,
    product,
  };
  const audits = [];
  const events = [];
  const tx = {
    productStructure: {
      findMany: async () => [{
        id: "019b0000-0000-7000-8000-000000000003",
        parentRevisionId: revision.id,
        parentRevision: revision,
        structureVersion: "1",
        status: "RELEASED",
        effectiveFrom,
        effectiveTo: null,
        lines: [{
          sequence: 10,
          componentProductId: "019b0000-0000-7000-8000-000000000004",
          quantity: { toString: () => "2.500000" },
          scrapRate: { toString: () => "0.0100" },
        }],
      }],
    },
    itemRevision: {
      updateMany: async ({ data }) => {
        Object.assign(revision, {
          status: data.status,
          releasedAt: data.releasedAt,
          releasedBy: data.releasedBy,
          version: revision.version + 1,
          updatedAt: data.updatedAt,
        });
        return { count: 1 };
      },
      findUniqueOrThrow: async () => revision,
    },
    product: {
      updateMany: async ({ data }) => {
        Object.assign(product, {
          currentRevisionId: data.currentRevisionId,
          status: data.status,
          version: product.version + 1,
          updatedAt: data.updatedAt,
        });
        return { count: 1 };
      },
      findUniqueOrThrow: async () => product,
    },
  };
  const prisma = {
    itemRevision: { findFirst: async () => revision },
    $transaction: async (work) => work(tx),
  };
  const audit = { record: async (input) => { audits.push(input); } };
  const eventPublisher = { enqueue: async (type, data) => { events.push({ type, data }); } };
  const service = new RevisionsService(prisma, audit, eventPublisher);

  const released = await service.release(revision.id, "approved", {
    actorId: "approver-1",
    companyCode: "AX",
    roles: ["plm:approver"],
  });

  assert.equal(released.status, RevisionStatus.RELEASED);
  assert.equal(product.status, ProductStatus.ACTIVE);
  assert.equal(product.currentRevisionId, revision.id);
  assert.equal(audits[0].action, "REVISION_RELEASED");
  assert.equal(audits[1].action, "PRODUCT_CURRENT_REVISION_CHANGED");
  assert.deepEqual(events.map((event) => event.type), [PLM_EVENT_TYPES.REVISION_RELEASED]);
  assert.equal(events[0].data.productId, product.id);
});

test("hides a Revision outside the caller company boundary", async () => {
  const service = new RevisionsService(
    { itemRevision: { findFirst: async () => null } },
    { record: async () => undefined },
    { enqueue: async () => undefined },
  );
  await assert.rejects(
    service.get("019b0000-0000-7000-8000-000000000002", {
      actorId: "viewer-1",
      companyCode: "OTHER",
      roles: ["plm:viewer"],
    }),
    (error) => error.problem?.status === 404,
  );
});
