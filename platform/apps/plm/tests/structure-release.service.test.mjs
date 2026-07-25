// EBOM Release가 Component Revision 고정과 감사기록을 한 트랜잭션에서 수행하는지 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { RevisionStatus, StructureStatus } from "../node_modules/.prisma-plm/client/index.js";
import { StructuresService } from "../dist/structures/structures.service.js";

test("pins omitted Component Revision to current Released Revision before Structure Release", async () => {
  const parentProductId = "019b0000-0000-7000-8000-000000000001";
  const parentRevisionId = "019b0000-0000-7000-8000-000000000002";
  const structureId = "019b0000-0000-7000-8000-000000000003";
  const componentProductId = "019b0000-0000-7000-8000-000000000004";
  const componentRevisionId = "019b0000-0000-7000-8000-000000000005";
  const line = {
    id: "019b0000-0000-7000-8000-000000000006",
    structureId,
    sequence: 10,
    componentProductId,
    componentRevisionId: null,
    quantity: { toString: () => "2.500000" },
    scrapRate: { toString: () => "0.0100" },
    note: null,
  };
  const structure = {
    id: structureId,
    parentRevisionId,
    structureVersion: "1",
    status: StructureStatus.IN_REVIEW,
    effectiveFrom: new Date("2026-07-18T00:00:00.000Z"),
    effectiveTo: null,
    legacyMdmBomId: null,
    createdBy: "author-1",
    submittedBy: "submitter-1",
    submittedAt: new Date(),
    reviewedBy: "reviewer-1",
    reviewedAt: new Date(),
    reviewComment: "reviewed",
    releasedBy: null,
    releasedAt: null,
    previousStructureId: null,
    version: 3,
    createdAt: new Date(),
    updatedAt: null,
    lines: [line],
    parentRevision: {
      id: parentRevisionId,
      productId: parentProductId,
      status: RevisionStatus.IN_REVIEW,
      product: { id: parentProductId, companyCode: "AX" },
    },
  };
  const audits = [];
  const tx = {
    itemRevision: {
      findUniqueOrThrow: async () => structure.parentRevision,
      count: async () => 1,
    },
    productStructure: {
      findMany: async () => [],
      updateMany: async ({ data }) => {
        Object.assign(structure, {
          status: data.status,
          releasedBy: data.releasedBy,
          releasedAt: data.releasedAt,
          version: structure.version + 1,
          updatedAt: data.updatedAt,
        });
        return { count: 1 };
      },
      findUniqueOrThrow: async () => structure,
    },
    productStructureLine: {
      update: async ({ data }) => { line.componentRevisionId = data.componentRevisionId; },
    },
  };
  const prisma = {
    productStructure: { findFirst: async () => structure },
    product: { findMany: async () => [{ id: componentProductId, currentRevisionId: componentRevisionId }] },
    itemRevision: {
      findMany: async () => [{ id: componentRevisionId, productId: componentProductId, status: RevisionStatus.RELEASED }],
    },
    productStructureLine: { findMany: async () => [] },
    $transaction: async (work) => work(tx),
  };
  const service = new StructuresService(prisma, { record: async (input) => { audits.push(input); } });

  const released = await service.release(structureId, "approved", {
    actorId: "approver-1",
    companyCode: "AX",
    roles: ["plm:approver"],
  });

  assert.equal(released.status, StructureStatus.RELEASED);
  assert.equal(line.componentRevisionId, componentRevisionId);
  assert.deepEqual(audits.map((audit) => audit.action), ["STRUCTURE_RELEASED"]);
});

test("returns direct and transitive where-used paths inside the caller company", async () => {
  const targetId = "019b0000-0000-7000-8000-000000000010";
  const parentId = "019b0000-0000-7000-8000-000000000011";
  const rootId = "019b0000-0000-7000-8000-000000000012";
  let receivedWhere;
  const lines = [
    {
      structureId: "019b0000-0000-7000-8000-000000000013",
      sequence: 10,
      componentProductId: targetId,
      structure: {
        parentRevisionId: "019b0000-0000-7000-8000-000000000014",
        parentRevision: { productId: parentId },
      },
    },
    {
      structureId: "019b0000-0000-7000-8000-000000000015",
      sequence: 10,
      componentProductId: parentId,
      structure: {
        parentRevisionId: "019b0000-0000-7000-8000-000000000016",
        parentRevision: { productId: rootId },
      },
    },
  ];
  const service = new StructuresService({
    product: { findFirst: async () => ({ id: targetId, companyCode: "AX" }) },
    productStructureLine: {
      findMany: async ({ where }) => {
        receivedWhere = where;
        return lines;
      },
    },
  }, { record: async () => undefined });

  const result = await service.whereUsed(targetId, {
    actorId: "viewer-1",
    companyCode: "AX",
    roles: ["plm:viewer"],
  });

  assert.equal(receivedWhere.structure.parentRevision.product.companyCode, "AX");
  assert.deepEqual(result[0].paths, [[targetId, parentId], [targetId, parentId, rootId]]);
});
