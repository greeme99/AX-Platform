// ECR·ECO 수명주기, 영향 Snapshot, Action 추적, 원자적 Baseline Release와 Outbox 발행을 관리한다.
import { Injectable } from "@nestjs/common";
import {
  PLM_EVENT_TYPES,
  type PlmEngineeringChangeApprovedPayload,
  type PlmEngineeringChangeCompletedPayload,
  type PlmRevisionReleasedPayload,
} from "@ax/event-schema";
import { v7 as uuidv7 } from "uuid";
import {
  ChangeStatus,
  ChangeType,
  ImpactTargetType,
  Prisma,
  ProductStatus,
  RevisionStatus,
  StructureStatus,
  type ChangeAction,
  type ChangeImpact,
  type ItemRevision,
} from "../../node_modules/.prisma-plm/client";
import type { ActorContext } from "../auth/actor-context";
import { AuditService } from "../common/audit.service";
import { EventPublisher } from "../common/event-publisher.service";
import { jsonSnapshot } from "../common/json-snapshot";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";
import { assertRevisionReleasable } from "../products/product-revision.policy";
import { assertStructureReleasable } from "../structures/product-structure.policy";
import type {
  CompleteChangeDto,
  CreateActionDto,
  CreateChangeDto,
  CreateImpactDto,
  ListChangesQuery,
  UpdateActionDto,
} from "./dto/change.dto";
import {
  assertActionModifiable,
  assertChangeApprovable,
  assertChangeRejectable,
  assertChangeSubmittable,
  assertConvertibleToEco,
  assertEcoCompletable,
  assertEcoStartable,
  assertImpactModifiable,
} from "./engineering-change.policy";

type ChangeWithRelations = Prisma.EngineeringChangeGetPayload<{
  include: { impacts: true; actions: true };
}>;

const CHANGE_INCLUDE = {
  impacts: { orderBy: { createdAt: "asc" as const } },
  actions: { orderBy: { createdAt: "asc" as const } },
};

@Injectable()
export class EngineeringChangesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventPublisher,
  ) {}

  async list(context: ActorContext, query: ListChangesQuery = {}): Promise<ChangeWithRelations[]> {
    return this.prisma.engineeringChange.findMany({
      where: {
        companyCode: context.companyCode,
        type: query.type,
        status: query.status,
        sourceSystem: query.sourceSystem,
        sourceRefId: query.sourceRefId,
      },
      include: CHANGE_INCLUDE,
      orderBy: { createdAt: "desc" },
    });
  }

  async get(id: string, context: ActorContext): Promise<ChangeWithRelations> {
    const change = await this.prisma.engineeringChange.findFirst({
      where: { id, companyCode: context.companyCode },
      include: CHANGE_INCLUDE,
    });
    if (!change) throw this.notFound("Engineering Change");
    return change;
  }

  async create(dto: CreateChangeDto, context: ActorContext): Promise<ChangeWithRelations> {
    if (dto.type === ChangeType.ECO && dto.parentEcrId) {
      await this.requireApprovedParentEcr(dto.parentEcrId, context.companyCode);
    }
    const id = uuidv7();
    const changeNo = this.generateChangeNo(dto.type, id);
    return this.prisma.$transaction(async (tx) => {
      const change = await tx.engineeringChange.create({
        data: {
          id,
          companyCode: context.companyCode,
          changeNo,
          type: dto.type,
          status: ChangeStatus.DRAFT,
          title: dto.title,
          reason: dto.reason,
          priority: dto.priority,
          requestedBy: context.actorId,
          sourceSystem: dto.sourceSystem,
          sourceRefType: dto.sourceRefType,
          sourceRefId: dto.sourceRefId,
          parentEcrId: dto.type === ChangeType.ECO ? dto.parentEcrId : undefined,
        },
        include: CHANGE_INCLUDE,
      });
      await this.audit.record(
        {
          ...context,
          action: "ENGINEERING_CHANGE_CREATED",
          resource: "EngineeringChange",
          resourceId: change.id,
          after: jsonSnapshot(change),
        },
        tx,
      );
      return change;
    });
  }

  async submit(id: string, context: ActorContext): Promise<ChangeWithRelations> {
    const current = await this.get(id, context);
    assertChangeSubmittable(current);
    if (current.type === ChangeType.ECO && current.parentEcrId) {
      await this.requireApprovedParentEcr(current.parentEcrId, context.companyCode);
    }
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const updated = await tx.engineeringChange.updateMany({
        where: { id, companyCode: context.companyCode, status: ChangeStatus.DRAFT },
        data: {
          status: ChangeStatus.SUBMITTED,
          submittedBy: context.actorId,
          submittedAt: now,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      if (updated.count !== 1) throw this.conflict("Engineering Change state conflict");
      const change = await tx.engineeringChange.findUniqueOrThrow({ where: { id }, include: CHANGE_INCLUDE });
      await this.audit.record(
        {
          ...context,
          action: "ENGINEERING_CHANGE_SUBMITTED",
          resource: "EngineeringChange",
          resourceId: id,
          before: jsonSnapshot(current),
          after: jsonSnapshot(change),
        },
        tx,
      );
      return change;
    });
  }

  async addImpact(id: string, dto: CreateImpactDto, context: ActorContext): Promise<ChangeImpact> {
    const current = await this.get(id, context);
    assertImpactModifiable(current);
    const snapshot = await this.captureTargetSnapshot(dto.targetType, dto.targetId, context.companyCode);

    return this.prisma.$transaction(async (tx) => {
      const impact = await tx.changeImpact.create({
        data: {
          id: uuidv7(),
          changeId: id,
          targetType: dto.targetType,
          targetId: dto.targetId,
          snapshot,
          impactType: dto.impactType,
          disposition: dto.disposition,
          comment: dto.comment,
          createdBy: context.actorId,
        },
      });
      if (current.type === ChangeType.ECR && current.status === ChangeStatus.SUBMITTED) {
        await tx.engineeringChange.updateMany({
          where: { id, status: ChangeStatus.SUBMITTED },
          data: { status: ChangeStatus.IMPACT_ANALYSIS, version: { increment: 1 }, updatedAt: new Date() },
        });
      }
      await this.audit.record(
        {
          ...context,
          action: "CHANGE_IMPACT_ADDED",
          resource: "EngineeringChange",
          resourceId: id,
          after: jsonSnapshot(impact),
        },
        tx,
      );
      return impact;
    });
  }

  async addAction(id: string, dto: CreateActionDto, context: ActorContext): Promise<ChangeAction> {
    const current = await this.get(id, context);
    assertActionModifiable(current);
    return this.prisma.$transaction(async (tx) => {
      const action = await tx.changeAction.create({
        data: {
          id: uuidv7(),
          changeId: id,
          actionType: dto.actionType,
          ownerId: dto.ownerId,
          dueAt: dto.dueAt ? new Date(dto.dueAt) : undefined,
          resultRef: dto.resultRef,
        },
      });
      await this.audit.record(
        {
          ...context,
          action: "CHANGE_ACTION_ADDED",
          resource: "EngineeringChange",
          resourceId: id,
          after: jsonSnapshot(action),
        },
        tx,
      );
      return action;
    });
  }

  async updateAction(
    id: string,
    actionId: string,
    dto: UpdateActionDto,
    context: ActorContext,
  ): Promise<ChangeAction> {
    if (Object.keys(dto).length === 0) throw this.conflict("Action update requires at least one field", 400);
    const current = await this.get(id, context);
    assertActionModifiable(current);
    const existing = current.actions.find((a) => a.id === actionId);
    if (!existing) throw this.notFound("Change Action");

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.changeAction.update({
        where: { id: actionId },
        data: {
          status: dto.status,
          dueAt: dto.dueAt !== undefined ? new Date(dto.dueAt) : undefined,
          resultRef: dto.resultRef,
          updatedAt: new Date(),
        },
      });
      await this.audit.record(
        {
          ...context,
          action: "CHANGE_ACTION_UPDATED",
          resource: "EngineeringChange",
          resourceId: id,
          before: jsonSnapshot(existing),
          after: jsonSnapshot(updated),
        },
        tx,
      );
      return updated;
    });
  }

  async approve(id: string, comment: string, context: ActorContext): Promise<ChangeWithRelations> {
    const current = await this.get(id, context);
    assertChangeApprovable(current, context.actorId);
    if (current.type === ChangeType.ECO && current.parentEcrId) {
      await this.requireApprovedParentEcr(current.parentEcrId, context.companyCode);
    }

    return this.prisma.$transaction(async (tx) => {
      const approvedAt = new Date();
      const allowedStatuses =
        current.type === ChangeType.ECR
          ? [ChangeStatus.SUBMITTED, ChangeStatus.IMPACT_ANALYSIS]
          : [ChangeStatus.SUBMITTED];
      const claimed = await tx.engineeringChange.updateMany({
        where: { id, companyCode: context.companyCode, status: { in: allowedStatuses } },
        data: {
          status: ChangeStatus.APPROVED,
          approvedBy: context.actorId,
          approvedAt,
          approvalComment: comment,
          version: { increment: 1 },
          updatedAt: approvedAt,
        },
      });
      if (claimed.count !== 1) throw this.conflict("Engineering Change approval state conflict");

      const change = await tx.engineeringChange.findUniqueOrThrow({ where: { id }, include: CHANGE_INCLUDE });
      await this.audit.record(
        {
          ...context,
          action: "ENGINEERING_CHANGE_APPROVED",
          resource: "EngineeringChange",
          resourceId: id,
          reason: comment,
          before: jsonSnapshot(current),
          after: jsonSnapshot(change),
        },
        tx,
      );

      const approvedEvent: PlmEngineeringChangeApprovedPayload = {
        changeId: change.id,
        changeNo: change.changeNo,
        changeType: change.type,
        status: "APPROVED",
        approvedAt: approvedAt.toISOString(),
        approvedBy: context.actorId,
        sourceSystem: change.sourceSystem ?? undefined,
        sourceRefType: change.sourceRefType ?? undefined,
        sourceRefId: change.sourceRefId ?? undefined,
        impactedTargets: change.impacts.map((impact) => ({
          targetType: impact.targetType,
          targetId: impact.targetId,
        })),
        companyCode: change.companyCode,
      };
      await this.events.enqueue(PLM_EVENT_TYPES.ENGINEERING_CHANGE_APPROVED, approvedEvent, tx);
      return change;
    });
  }

  async reject(id: string, reason: string, context: ActorContext): Promise<ChangeWithRelations> {
    const current = await this.get(id, context);
    assertChangeRejectable(current, context.actorId);

    return this.prisma.$transaction(async (tx) => {
      const rejectedAt = new Date();
      const allowedStatuses =
        current.type === ChangeType.ECR
          ? [ChangeStatus.SUBMITTED, ChangeStatus.IMPACT_ANALYSIS]
          : [ChangeStatus.SUBMITTED];
      const claimed = await tx.engineeringChange.updateMany({
        where: { id, companyCode: context.companyCode, status: { in: allowedStatuses } },
        data: {
          status: ChangeStatus.REJECTED,
          rejectedBy: context.actorId,
          rejectedAt,
          rejectionReason: reason,
          version: { increment: 1 },
          updatedAt: rejectedAt,
        },
      });
      if (claimed.count !== 1) throw this.conflict("Engineering Change rejection state conflict");

      const change = await tx.engineeringChange.findUniqueOrThrow({ where: { id }, include: CHANGE_INCLUDE });
      await this.audit.record(
        {
          ...context,
          action: "ENGINEERING_CHANGE_REJECTED",
          resource: "EngineeringChange",
          resourceId: id,
          reason,
          before: jsonSnapshot(current),
          after: jsonSnapshot(change),
        },
        tx,
      );
      return change;
    });
  }

  async convertToEco(id: string, context: ActorContext): Promise<ChangeWithRelations> {
    const ecr = await this.get(id, context);
    assertConvertibleToEco(ecr);

    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const claimed = await tx.engineeringChange.updateMany({
        where: { id, companyCode: context.companyCode, type: ChangeType.ECR, status: ChangeStatus.APPROVED },
        data: { status: ChangeStatus.CONVERTED, version: { increment: 1 }, updatedAt: now },
      });
      if (claimed.count !== 1) throw this.conflict("ECR conversion state conflict");

      const ecoId = uuidv7();
      const eco = await tx.engineeringChange.create({
        data: {
          id: ecoId,
          companyCode: context.companyCode,
          changeNo: this.generateChangeNo(ChangeType.ECO, ecoId),
          type: ChangeType.ECO,
          status: ChangeStatus.DRAFT,
          title: ecr.title,
          reason: ecr.reason,
          priority: ecr.priority,
          requestedBy: context.actorId,
          sourceSystem: ecr.sourceSystem,
          sourceRefType: ecr.sourceRefType,
          sourceRefId: ecr.sourceRefId,
          parentEcrId: ecr.id,
          impacts: {
            create: ecr.impacts.map((impact) => ({
              id: uuidv7(),
              targetType: impact.targetType,
              targetId: impact.targetId,
              snapshot: impact.snapshot as Prisma.InputJsonValue,
              impactType: impact.impactType,
              disposition: impact.disposition,
              comment: impact.comment,
              createdBy: context.actorId,
            })),
          },
        },
        include: CHANGE_INCLUDE,
      });

      const updatedEcr = await tx.engineeringChange.findUniqueOrThrow({ where: { id }, include: CHANGE_INCLUDE });
      await this.audit.record(
        {
          ...context,
          action: "ECR_CONVERTED_TO_ECO",
          resource: "EngineeringChange",
          resourceId: ecr.id,
          before: jsonSnapshot(ecr),
          after: jsonSnapshot({ ecr: updatedEcr, ecoId: eco.id, ecoNo: eco.changeNo }),
        },
        tx,
      );
      return eco;
    });
  }

  async start(id: string, context: ActorContext): Promise<ChangeWithRelations> {
    const current = await this.get(id, context);
    assertEcoStartable(current);

    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const claimed = await tx.engineeringChange.updateMany({
        where: { id, companyCode: context.companyCode, type: ChangeType.ECO, status: ChangeStatus.APPROVED },
        data: {
          status: ChangeStatus.IN_IMPLEMENTATION,
          startedBy: context.actorId,
          startedAt: now,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      if (claimed.count !== 1) throw this.conflict("ECO start state conflict");

      const change = await tx.engineeringChange.findUniqueOrThrow({ where: { id }, include: CHANGE_INCLUDE });
      await this.audit.record(
        {
          ...context,
          action: "ECO_IMPLEMENTATION_STARTED",
          resource: "EngineeringChange",
          resourceId: id,
          before: jsonSnapshot(current),
          after: jsonSnapshot(change),
        },
        tx,
      );
      return change;
    });
  }

  async complete(id: string, dto: CompleteChangeDto, context: ActorContext): Promise<ChangeWithRelations> {
    const current = await this.get(id, context);
    assertEcoCompletable(current, context.actorId);
    const revisionIds = [...new Set(dto.releaseRevisionIds)];
    const structureIds = [...new Set(dto.releaseStructureIds ?? [])];

    return this.prisma.$transaction(async (tx) => {
      const completedAt = new Date();

      for (const structureId of structureIds) {
        await this.ensureStructureReleased(tx, structureId, dto.comment, completedAt, context);
      }
      for (const revisionId of revisionIds) {
        await this.ensureRevisionReleased(tx, revisionId, id, dto.comment, completedAt, context);
      }

      const claimed = await tx.engineeringChange.updateMany({
        where: { id, companyCode: context.companyCode, type: ChangeType.ECO, status: ChangeStatus.IN_IMPLEMENTATION },
        data: {
          status: ChangeStatus.COMPLETED,
          completedBy: context.actorId,
          completedAt,
          completionComment: dto.comment,
          version: { increment: 1 },
          updatedAt: completedAt,
        },
      });
      if (claimed.count !== 1) throw this.conflict("ECO completion state conflict");

      const change = await tx.engineeringChange.findUniqueOrThrow({ where: { id }, include: CHANGE_INCLUDE });
      await this.audit.record(
        {
          ...context,
          action: "ENGINEERING_CHANGE_COMPLETED",
          resource: "EngineeringChange",
          resourceId: id,
          reason: dto.comment,
          before: jsonSnapshot(current),
          after: jsonSnapshot(change),
        },
        tx,
      );

      const completedEvent: PlmEngineeringChangeCompletedPayload = {
        changeId: change.id,
        changeNo: change.changeNo,
        status: "COMPLETED",
        completedAt: completedAt.toISOString(),
        releasedRevisionIds: revisionIds,
        releasedStructureIds: structureIds.length > 0 ? structureIds : undefined,
        sourceSystem: change.sourceSystem ?? undefined,
        sourceRefType: change.sourceRefType ?? undefined,
        sourceRefId: change.sourceRefId ?? undefined,
        companyCode: change.companyCode,
      };
      await this.events.enqueue(PLM_EVENT_TYPES.ENGINEERING_CHANGE_COMPLETED, completedEvent, tx);
      return change;
    });
  }

  private async ensureStructureReleased(
    tx: Prisma.TransactionClient,
    structureId: string,
    comment: string,
    releasedAt: Date,
    context: ActorContext,
  ): Promise<void> {
    const structure = await tx.productStructure.findFirst({
      where: { id: structureId, parentRevision: { product: { companyCode: context.companyCode } } },
      include: { lines: { orderBy: { sequence: "asc" } }, parentRevision: true },
    });
    if (!structure) throw this.conflict(`Structure ${structureId} not found in caller company`);
    if (structure.status === StructureStatus.RELEASED) return;

    assertStructureReleasable(structure, structure.parentRevision.status, context.actorId);
    const previous = await tx.productStructure.findMany({
      where: { parentRevisionId: structure.parentRevisionId, status: StructureStatus.RELEASED },
    });
    if (previous.length > 1) throw this.conflict("Multiple Released Structures exist for the Parent Revision");
    if (previous[0]) {
      const superseded = await tx.productStructure.updateMany({
        where: { id: previous[0].id, status: StructureStatus.RELEASED },
        data: { status: StructureStatus.SUPERSEDED, version: { increment: 1 }, updatedAt: releasedAt },
      });
      if (superseded.count !== 1) throw this.conflict("Current Structure Supersede conflict");
    }

    const claimed = await tx.productStructure.updateMany({
      where: { id: structureId, status: StructureStatus.IN_REVIEW, reviewedAt: structure.reviewedAt },
      data: {
        status: StructureStatus.RELEASED,
        releasedBy: context.actorId,
        releasedAt,
        previousStructureId: previous[0]?.id,
        version: { increment: 1 },
        updatedAt: releasedAt,
      },
    });
    if (claimed.count !== 1) throw this.conflict("Structure Release state conflict");
    const after = await tx.productStructure.findUniqueOrThrow({
      where: { id: structureId },
      include: { lines: { orderBy: { sequence: "asc" } } },
    });
    await this.audit.record(
      {
        ...context,
        action: "STRUCTURE_RELEASED",
        resource: "ProductStructure",
        resourceId: structureId,
        reason: comment,
        before: jsonSnapshot(structure),
        after: jsonSnapshot(after),
      },
      tx,
    );
  }

  private async ensureRevisionReleased(
    tx: Prisma.TransactionClient,
    revisionId: string,
    ecoId: string,
    comment: string,
    releasedAt: Date,
    context: ActorContext,
  ): Promise<void> {
    const current = await tx.itemRevision.findFirst({
      where: { id: revisionId, product: { companyCode: context.companyCode } },
      include: { product: true },
    });
    if (!current) throw this.conflict(`Revision ${revisionId} not found in caller company`);
    if (current.status === RevisionStatus.RELEASED) {
      if (current.changeId && current.changeId !== ecoId) {
        throw this.conflict(`Revision ${revisionId} is already linked to another Engineering Change`);
      }
      return;
    }

    assertRevisionReleasable(current, context.actorId);
    const previousId = current.product.currentRevisionId;
    if (current.supersedesRevisionId && current.supersedesRevisionId !== previousId) {
      throw this.conflict("supersedesRevisionId no longer matches the Product Current Revision");
    }
    const structures = await tx.productStructure.findMany({
      where: { parentRevisionId: revisionId },
      select: { id: true, status: true },
    });
    const activeStructures = structures.filter((structure) => structure.status !== StructureStatus.SUPERSEDED);
    const releasedStructures = activeStructures.filter((structure) => structure.status === StructureStatus.RELEASED);
    if (structures.length > 0 && (activeStructures.length !== 1 || releasedStructures.length !== 1)) {
      throw this.conflict("Revision with EBOM requires exactly one Released Structure and no unfinished Structure");
    }

    const claimed = await tx.itemRevision.updateMany({
      where: { id: revisionId, status: RevisionStatus.IN_REVIEW, reviewedAt: current.reviewedAt },
      data: {
        status: RevisionStatus.RELEASED,
        releasedAt,
        releasedBy: context.actorId,
        supersedesRevisionId: previousId,
        changeId: ecoId,
        version: { increment: 1 },
        updatedAt: releasedAt,
      },
    });
    if (claimed.count !== 1) throw this.conflict("Revision Release state conflict");

    let previousBefore: ItemRevision | null = null;
    let previousAfter: ItemRevision | null = null;
    if (previousId && previousId !== revisionId) {
      previousBefore = await tx.itemRevision.findUniqueOrThrow({ where: { id: previousId } });
      const superseded = await tx.itemRevision.updateMany({
        where: { id: previousId, productId: current.productId, status: RevisionStatus.RELEASED },
        data: { status: RevisionStatus.SUPERSEDED, version: { increment: 1 }, updatedAt: releasedAt },
      });
      if (superseded.count !== 1) throw this.conflict("Current Revision Supersede conflict");
      previousAfter = await tx.itemRevision.findUniqueOrThrow({ where: { id: previousId } });
    }

    const productUpdate = await tx.product.updateMany({
      where: { id: current.productId, version: current.product.version },
      data: {
        currentRevisionId: revisionId,
        status: ProductStatus.ACTIVE,
        version: { increment: 1 },
        updatedAt: releasedAt,
      },
    });
    if (productUpdate.count !== 1) throw this.conflict("Product Current Revision conflict");

    const revision = await tx.itemRevision.findUniqueOrThrow({ where: { id: revisionId } });
    const product = await tx.product.findUniqueOrThrow({ where: { id: current.productId } });
    await this.audit.record(
      {
        ...context,
        action: "REVISION_RELEASED",
        resource: "ItemRevision",
        resourceId: revisionId,
        reason: comment,
        before: jsonSnapshot(current),
        after: jsonSnapshot(revision),
      },
      tx,
    );
    if (previousBefore && previousAfter) {
      await this.audit.record(
        {
          ...context,
          action: "REVISION_SUPERSEDED",
          resource: "ItemRevision",
          resourceId: previousBefore.id,
          reason: comment,
          before: jsonSnapshot(previousBefore),
          after: jsonSnapshot(previousAfter),
        },
        tx,
      );
    }
    await this.audit.record(
      {
        ...context,
        action: "PRODUCT_CURRENT_REVISION_CHANGED",
        resource: "Product",
        resourceId: product.id,
        reason: comment,
        before: jsonSnapshot(current.product),
        after: jsonSnapshot(product),
      },
      tx,
    );

    const releasedEvent: PlmRevisionReleasedPayload = {
      productId: product.id,
      productCode: product.productCode,
      revisionId: revision.id,
      revisionCode: revision.revisionCode,
      status: "RELEASED",
      effectiveFrom: revision.effectiveFrom!.toISOString().slice(0, 10),
      effectiveTo: revision.effectiveTo?.toISOString().slice(0, 10),
      supersedesRevisionId: previousId ?? undefined,
      changeId: ecoId,
      drawingNo: revision.drawingNo ?? undefined,
      companyCode: product.companyCode,
    };
    await this.events.enqueue(PLM_EVENT_TYPES.REVISION_RELEASED, releasedEvent, tx);
  }

  private async captureTargetSnapshot(
    targetType: ImpactTargetType,
    targetId: string,
    companyCode: string,
  ): Promise<Prisma.InputJsonValue> {
    if (targetType === ImpactTargetType.PRODUCT) {
      const product = await this.prisma.product.findFirst({ where: { id: targetId, companyCode } });
      if (!product) throw this.conflict(`Product ${targetId} not found in caller company`);
      return jsonSnapshot(product) as Prisma.InputJsonValue;
    }
    if (targetType === ImpactTargetType.REVISION) {
      const revision = await this.prisma.itemRevision.findFirst({
        where: { id: targetId, product: { companyCode } },
      });
      if (!revision) throw this.conflict(`Revision ${targetId} not found in caller company`);
      return jsonSnapshot(revision) as Prisma.InputJsonValue;
    }
    if (targetType === ImpactTargetType.STRUCTURE) {
      const structure = await this.prisma.productStructure.findFirst({
        where: { id: targetId, parentRevision: { product: { companyCode } } },
        include: { lines: { orderBy: { sequence: "asc" } } },
      });
      if (!structure) throw this.conflict(`Structure ${targetId} not found in caller company`);
      return jsonSnapshot(structure) as Prisma.InputJsonValue;
    }
    return { targetType, targetId, capturedAt: new Date().toISOString() };
  }

  private async requireApprovedParentEcr(parentEcrId: string, companyCode: string) {
    const parent = await this.prisma.engineeringChange.findFirst({
      where: {
        id: parentEcrId,
        companyCode,
        type: ChangeType.ECR,
        status: { in: [ChangeStatus.APPROVED, ChangeStatus.CONVERTED] },
      },
      select: { id: true },
    });
    if (!parent) throw this.conflict("parentEcrId must reference an APPROVED or CONVERTED ECR in the same company");
    return parent;
  }

  private generateChangeNo(type: ChangeType, id: string): string {
    const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
    const suffix = id.replaceAll("-", "").slice(-6).toUpperCase();
    return `${type}-${date}-${suffix}`;
  }

  private notFound(resource: string): ProblemException {
    return new ProblemException({
      type: "https://ax.example/problems/change-not-found",
      title: `${resource} not found`,
      status: 404,
    });
  }

  private conflict(detail: string, status = 409): ProblemException {
    return new ProblemException({
      type: "https://ax.example/problems/change-conflict",
      title: status === 400 ? "Invalid Engineering Change request" : "Engineering Change conflict",
      status,
      detail,
    });
  }
}
