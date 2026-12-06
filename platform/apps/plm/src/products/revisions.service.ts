// Item Revision 작성·검토·Release와 원자적 Supersede를 관리한다.
import { Injectable } from "@nestjs/common";
import { PLM_EVENT_TYPES, type PlmRevisionReleasedPayload } from "@ax/event-schema";
import { v7 as uuidv7 } from "uuid";
import { Prisma, ProductStatus, RevisionStatus, type ItemRevision } from "../../node_modules/.prisma-plm/client";
import type { ActorContext } from "../auth/actor-context";
import { AuditService } from "../common/audit.service";
import { EventPublisher } from "../common/event-publisher.service";
import { jsonSnapshot } from "../common/json-snapshot";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";
import type { CreateRevisionDto, ListRevisionsQuery, ReviewRevisionDto, UpdateRevisionDto } from "./dto/revision.dto";
import {
  assertEffectiveDates,
  assertRevisionEditable,
  assertRevisionReleasable,
  assertRevisionReviewable,
} from "./product-revision.policy";

type RevisionWithProduct = Prisma.ItemRevisionGetPayload<{ include: { product: true } }>;

@Injectable()
export class RevisionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventPublisher,
  ) {}

  async list(productId: string, context: ActorContext, query: ListRevisionsQuery = {}): Promise<ItemRevision[]> {
    await this.product(productId, context);
    const asOfDate = query.asOf ? this.date(query.asOf) : undefined;
    if (query.asOf && (!asOfDate || Number.isNaN(asOfDate.getTime()) || asOfDate.toISOString().slice(0, 10) !== query.asOf)) {
      throw this.conflict("asOf must be a valid YYYY-MM-DD date", 400);
    }
    const where: Prisma.ItemRevisionWhereInput = {
      productId,
      ...(query.status ? { status: query.status } : {}),
      ...(asOfDate ? {
        effectiveFrom: { lte: asOfDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: asOfDate } }],
      } : {}),
    };
    return this.prisma.itemRevision.findMany({ where, orderBy: { revisionCode: "asc" } });
  }

  async get(id: string, context: ActorContext): Promise<ItemRevision> {
    const { product: _product, ...revision } = await this.getWithProduct(id, context);
    return revision;
  }

  private async getWithProduct(id: string, context: ActorContext): Promise<RevisionWithProduct> {
    const revision = await this.prisma.itemRevision.findFirst({
      where: { id, product: { companyCode: context.companyCode } },
      include: { product: true },
    });
    if (!revision) throw this.notFound();
    return revision;
  }

  async create(productId: string, dto: CreateRevisionDto, context: ActorContext): Promise<ItemRevision> {
    await this.product(productId, context);
    if (dto.supersedesRevisionId) {
      const superseded = await this.prisma.itemRevision.findFirst({
        where: { id: dto.supersedesRevisionId, productId, status: RevisionStatus.RELEASED },
      });
      if (!superseded) throw this.conflict("supersedesRevisionId must reference a Released Revision of the same Product");
    }
    const effectiveFrom = this.date(dto.effectiveFrom);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const revision = await tx.itemRevision.create({
          data: {
            id: uuidv7(),
            productId,
            revisionCode: dto.revisionCode,
            spec: dto.spec,
            drawingNo: dto.drawingNo,
            effectiveFrom,
            supersedesRevisionId: dto.supersedesRevisionId,
            changeId: dto.changeId,
            createdBy: context.actorId,
          },
        });
        await this.audit.record({
          ...context,
          action: "REVISION_CREATED",
          resource: "ItemRevision",
          resourceId: revision.id,
          after: jsonSnapshot(revision),
        }, tx);
        return revision;
      });
    } catch (error) {
      this.rethrowConflict(error, "Revision Code already exists for the Product");
    }
  }

  async update(id: string, version: number, dto: UpdateRevisionDto, context: ActorContext): Promise<ItemRevision> {
    if (Object.keys(dto).length === 0) throw this.conflict("Revision update requires at least one field", 400);
    const current = await this.getWithProduct(id, context);
    assertRevisionEditable(current.status);
    const effectiveFrom = dto.effectiveFrom === undefined ? current.effectiveFrom : this.date(dto.effectiveFrom);
    const effectiveTo = dto.effectiveTo === undefined ? current.effectiveTo : this.date(dto.effectiveTo);
    assertEffectiveDates(effectiveFrom, effectiveTo);

    return this.prisma.$transaction(async (tx) => {
      const result = await tx.itemRevision.updateMany({
        where: { id, version, status: RevisionStatus.DRAFT },
        data: {
          spec: dto.spec,
          drawingNo: dto.drawingNo,
          effectiveFrom,
          effectiveTo,
          version: { increment: 1 },
          updatedAt: new Date(),
        },
      });
      if (result.count !== 1) throw this.conflict("Revision Version or state conflict");
      const revision = await tx.itemRevision.findUniqueOrThrow({ where: { id } });
      await this.audit.record({
        ...context,
        action: "REVISION_UPDATED",
        resource: "ItemRevision",
        resourceId: id,
        before: jsonSnapshot(current),
        after: jsonSnapshot(revision),
      }, tx);
      return revision;
    });
  }

  async submit(id: string, context: ActorContext): Promise<ItemRevision> {
    const current = await this.getWithProduct(id, context);
    assertRevisionEditable(current.status);
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.itemRevision.updateMany({
        where: { id, status: RevisionStatus.DRAFT },
        data: {
          status: RevisionStatus.IN_REVIEW,
          submittedBy: context.actorId,
          submittedAt: new Date(),
          version: { increment: 1 },
          updatedAt: new Date(),
        },
      });
      if (result.count !== 1) throw this.conflict("Revision state conflict");
      const revision = await tx.itemRevision.findUniqueOrThrow({ where: { id } });
      await this.audit.record({
        ...context,
        action: "REVISION_SUBMITTED",
        resource: "ItemRevision",
        resourceId: id,
        before: jsonSnapshot(current),
        after: jsonSnapshot(revision),
      }, tx);
      return revision;
    });
  }

  async review(id: string, dto: ReviewRevisionDto, context: ActorContext): Promise<ItemRevision> {
    const current = await this.getWithProduct(id, context);
    assertRevisionReviewable(current, context.actorId);
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.itemRevision.updateMany({
        where: { id, status: RevisionStatus.IN_REVIEW, reviewedAt: null },
        data: {
          reviewedBy: context.actorId,
          reviewedAt: new Date(),
          reviewComment: dto.comment,
          version: { increment: 1 },
          updatedAt: new Date(),
        },
      });
      if (result.count !== 1) throw this.conflict("Revision review state conflict");
      const revision = await tx.itemRevision.findUniqueOrThrow({ where: { id } });
      await this.audit.record({
        ...context,
        action: "REVISION_REVIEWED",
        resource: "ItemRevision",
        resourceId: id,
        reason: dto.comment,
        before: jsonSnapshot(current),
        after: jsonSnapshot(revision),
      }, tx);
      return revision;
    });
  }

  async release(id: string, comment: string, context: ActorContext): Promise<ItemRevision> {
    const current = await this.getWithProduct(id, context);
    assertRevisionReleasable(current, context.actorId);

    return this.prisma.$transaction(async (tx) => {
      const releasedAt = new Date();
      const previousId = current.product.currentRevisionId;
      if (current.supersedesRevisionId && current.supersedesRevisionId !== previousId) {
        throw this.conflict("supersedesRevisionId no longer matches the Product Current Revision");
      }
      const structures = await tx.productStructure.findMany({
        where: { parentRevisionId: id },
        include: { lines: { orderBy: { sequence: "asc" } }, parentRevision: true },
      });
      const activeStructures = structures.filter((structure) => structure.status !== "SUPERSEDED");
      const releasedStructures = activeStructures.filter((structure) => structure.status === "RELEASED");
      if (structures.length > 0 && (activeStructures.length !== 1 || releasedStructures.length !== 1)) {
        throw this.conflict("Revision with EBOM requires exactly one Released Structure and no unfinished Structure");
      }
      const claimed = await tx.itemRevision.updateMany({
        where: { id, status: RevisionStatus.IN_REVIEW, reviewedAt: current.reviewedAt },
        data: {
          status: RevisionStatus.RELEASED,
          releasedAt,
          releasedBy: context.actorId,
          supersedesRevisionId: previousId,
          version: { increment: 1 },
          updatedAt: releasedAt,
        },
      });
      if (claimed.count !== 1) throw this.conflict("Revision Release state conflict");

      let previousBefore: ItemRevision | null = null;
      let previousAfter: ItemRevision | null = null;
      if (previousId && previousId !== id) {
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
          currentRevisionId: id,
          status: ProductStatus.ACTIVE,
          version: { increment: 1 },
          updatedAt: releasedAt,
        },
      });
      if (productUpdate.count !== 1) throw this.conflict("Product Current Revision conflict");

      const revision = await tx.itemRevision.findUniqueOrThrow({ where: { id } });
      const product = await tx.product.findUniqueOrThrow({ where: { id: current.productId } });
      await this.audit.record({
        ...context,
        action: "REVISION_RELEASED",
        resource: "ItemRevision",
        resourceId: id,
        reason: comment,
        before: jsonSnapshot(current),
        after: jsonSnapshot(revision),
      }, tx);
      if (previousBefore && previousAfter) {
        await this.audit.record({
          ...context,
          action: "REVISION_SUPERSEDED",
          resource: "ItemRevision",
          resourceId: previousBefore.id,
          reason: comment,
          before: jsonSnapshot(previousBefore),
          after: jsonSnapshot(previousAfter),
        }, tx);
      }
      await this.audit.record({
        ...context,
        action: "PRODUCT_CURRENT_REVISION_CHANGED",
        resource: "Product",
        resourceId: product.id,
        reason: comment,
        before: jsonSnapshot(current.product),
        after: jsonSnapshot(product),
      }, tx);
      const releasedEvent: PlmRevisionReleasedPayload = {
        productId: product.id,
        productCode: product.productCode,
        revisionId: revision.id,
        revisionCode: revision.revisionCode,
        status: "RELEASED",
        effectiveFrom: revision.effectiveFrom!.toISOString().slice(0, 10),
        effectiveTo: revision.effectiveTo?.toISOString().slice(0, 10),
        supersedesRevisionId: previousId ?? undefined,
        changeId: revision.changeId ?? undefined,
        drawingNo: revision.drawingNo ?? undefined,
        companyCode: product.companyCode,
      };
      await this.events.enqueue(PLM_EVENT_TYPES.REVISION_RELEASED, releasedEvent, tx);
      return revision;
    });
  }

  private async product(id: string, context: ActorContext) {
    const product = await this.prisma.product.findFirst({ where: { id, companyCode: context.companyCode } });
    if (!product) throw new ProblemException({
      type: "https://ax.example/problems/product-not-found",
      title: "Product not found",
      status: 404,
    });
    return product;
  }

  private date(value?: string): Date | undefined {
    return value ? new Date(`${value}T00:00:00.000Z`) : undefined;
  }

  private notFound(): ProblemException {
    return new ProblemException({
      type: "https://ax.example/problems/revision-not-found",
      title: "Revision not found",
      status: 404,
    });
  }

  private conflict(detail: string, status = 409): ProblemException {
    return new ProblemException({
      type: "https://ax.example/problems/revision-conflict",
      title: status === 400 ? "Invalid Revision update" : "Revision conflict",
      status,
      detail,
    });
  }

  private rethrowConflict(error: unknown, detail: string): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw this.conflict(detail);
    throw error;
  }
}
