// G2-3 EngineeringChange 승인·전환·완료의 원자적 Baseline Release와 Outbox 발행을 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { PLM_EVENT_TYPES } from "@ax/event-schema";
import {
  ChangeActionStatus,
  ChangePriority,
  ChangeStatus,
  ChangeType,
  ImpactDisposition,
  ImpactTargetType,
  ImpactType,
  ProductStatus,
  ProductType,
  RevisionStatus,
} from "../node_modules/.prisma-plm/client/index.js";
import { EngineeringChangesService } from "../dist/changes/engineering-changes.service.js";

test("ECR approve enqueues ENGINEERING_CHANGE_APPROVED with impactedTargets atomically", async () => {
  const ecr = {
    id: "019b0000-0000-7000-8000-000000000101",
    companyCode: "1000",
    changeNo: "ECR-20261206-000101",
    type: ChangeType.ECR,
    status: ChangeStatus.IMPACT_ANALYSIS,
    title: "PCB 레이아웃 개선",
    reason: "EMI 개선",
    priority: ChangePriority.HIGH,
    requestedBy: "eng-1",
    submittedBy: "eng-1",
    parentEcrId: null,
    sourceSystem: "RDM",
    sourceRefType: "NPI_TASK",
    sourceRefId: "NPI-100",
    version: 2,
    impacts: [
      {
        id: "imp-1",
        targetType: ImpactTargetType.PRODUCT,
        targetId: "019b0000-0000-7000-8000-000000000001",
        snapshot: { productCode: "P-100" },
        impactType: ImpactType.FUNCTION,
        disposition: ImpactDisposition.CHANGE_REQUIRED,
      },
    ],
    actions: [],
  };
  const audits = [];
  const events = [];
  const tx = {
    engineeringChange: {
      updateMany: async ({ data }) => {
        Object.assign(ecr, { status: data.status, approvedBy: data.approvedBy, approvedAt: data.approvedAt });
        return { count: 1 };
      },
      findUniqueOrThrow: async () => ecr,
    },
  };
  const prisma = {
    engineeringChange: { findFirst: async () => ecr },
    $transaction: async (work) => work(tx),
  };
  const service = new EngineeringChangesService(
    prisma,
    { record: async (entry) => audits.push(entry) },
    { enqueue: async (type, data) => events.push({ type, data }) },
  );

  const approved = await service.approve(ecr.id, "영향분석 적정", {
    actorId: "approver-1",
    companyCode: "1000",
    roles: ["plm:approver"],
  });

  assert.equal(approved.status, ChangeStatus.APPROVED);
  assert.equal(audits[0].action, "ENGINEERING_CHANGE_APPROVED");
  assert.deepEqual(events.map((e) => e.type), [PLM_EVENT_TYPES.ENGINEERING_CHANGE_APPROVED]);
  assert.equal(events[0].data.changeNo, ecr.changeNo);
  assert.deepEqual(events[0].data.impactedTargets, [
    { targetType: ImpactTargetType.PRODUCT, targetId: "019b0000-0000-7000-8000-000000000001" },
  ]);
});

test("ECO complete atomically releases Revision, supersedes prior, and emits both registered PLM events", async () => {
  const effectiveFrom = new Date("2026-12-06T00:00:00.000Z");
  const product = {
    id: "019b0000-0000-7000-8000-000000000001",
    companyCode: "1000",
    productCode: "P-100",
    productName: "Control Board",
    productType: ProductType.PRODUCT,
    baseUom: "EA",
    status: ProductStatus.ACTIVE,
    currentRevisionId: "019b0000-0000-7000-8000-000000000010",
    version: 2,
  };
  const prevRev = {
    id: "019b0000-0000-7000-8000-000000000010",
    productId: product.id,
    revisionCode: "A",
    status: RevisionStatus.RELEASED,
    version: 3,
  };
  const nextRev = {
    id: "019b0000-0000-7000-8000-000000000011",
    productId: product.id,
    revisionCode: "B",
    spec: "Rev B spec",
    drawingNo: "DWG-100-B",
    status: RevisionStatus.IN_REVIEW,
    effectiveFrom,
    effectiveTo: null,
    createdBy: "eng-1",
    submittedBy: "eng-1",
    reviewedBy: "rev-1",
    reviewedAt: new Date("2026-12-06T01:00:00.000Z"),
    supersedesRevisionId: prevRev.id,
    changeId: null,
    version: 2,
    product,
  };
  const eco = {
    id: "019b0000-0000-7000-8000-000000000201",
    companyCode: "1000",
    changeNo: "ECO-20261206-000201",
    type: ChangeType.ECO,
    status: ChangeStatus.IN_IMPLEMENTATION,
    title: "Rev B 릴리즈",
    reason: "EMI 개선 시행",
    priority: ChangePriority.HIGH,
    requestedBy: "eng-1",
    submittedBy: "eng-1",
    parentEcrId: "019b0000-0000-7000-8000-000000000101",
    impacts: [],
    actions: [{ id: "act-1", status: ChangeActionStatus.COMPLETED }],
    version: 3,
  };
  const audits = [];
  const events = [];
  const tx = {
    itemRevision: {
      findFirst: async () => nextRev,
      updateMany: async ({ where, data }) => {
        if (where.id === nextRev.id) Object.assign(nextRev, data);
        if (where.id === prevRev.id) Object.assign(prevRev, data);
        return { count: 1 };
      },
      findUniqueOrThrow: async ({ where }) => (where.id === prevRev.id ? prevRev : nextRev),
    },
    productStructure: { findMany: async () => [] },
    product: {
      updateMany: async ({ data }) => {
        Object.assign(product, data);
        return { count: 1 };
      },
      findUniqueOrThrow: async () => product,
    },
    engineeringChange: {
      updateMany: async ({ data }) => {
        Object.assign(eco, data);
        return { count: 1 };
      },
      findUniqueOrThrow: async () => eco,
    },
  };
  const prisma = {
    engineeringChange: { findFirst: async () => eco },
    $transaction: async (work) => work(tx),
  };
  const service = new EngineeringChangesService(
    prisma,
    { record: async (entry) => audits.push(entry) },
    { enqueue: async (type, data) => events.push({ type, data }) },
  );

  const completed = await service.complete(
    eco.id,
    { comment: "ECO 최종 승인 및 릴리즈", releaseRevisionIds: [nextRev.id] },
    { actorId: "approver-1", companyCode: "1000", roles: ["plm:approver"] },
  );

  assert.equal(completed.status, ChangeStatus.COMPLETED);
  assert.equal(nextRev.status, RevisionStatus.RELEASED);
  assert.equal(nextRev.changeId, eco.id);
  assert.equal(prevRev.status, RevisionStatus.SUPERSEDED);
  assert.equal(product.currentRevisionId, nextRev.id);
  assert.deepEqual(
    events.map((e) => e.type),
    [PLM_EVENT_TYPES.REVISION_RELEASED, PLM_EVENT_TYPES.ENGINEERING_CHANGE_COMPLETED],
  );
  assert.equal(events[0].data.changeId, eco.id);
  assert.deepEqual(events[1].data.releasedRevisionIds, [nextRev.id]);
  assert.ok(audits.some((a) => a.action === "ENGINEERING_CHANGE_COMPLETED"));
});

test("hides Engineering Change outside caller company boundary with 404", async () => {
  const service = new EngineeringChangesService(
    { engineeringChange: { findFirst: async () => null } },
    { record: async () => {} },
    { enqueue: async () => {} },
  );
  await assert.rejects(
    service.get("019b0000-0000-7000-8000-000000000101", {
      actorId: "viewer-1",
      companyCode: "9999",
      roles: ["plm:viewer"],
    }),
    (error) => error.problem?.status === 404,
  );
});
