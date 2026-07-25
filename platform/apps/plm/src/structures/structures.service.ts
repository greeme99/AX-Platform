// Product Revision별 EBOM 작성·검토·Release와 Where-used를 관리한다.
import { Injectable } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import {
  Prisma,
  RevisionStatus,
  StructureStatus,
  type ProductStructureLine,
} from "../../node_modules/.prisma-plm/client";
import type { ActorContext } from "../auth/actor-context";
import { AuditService } from "../common/audit.service";
import { jsonSnapshot } from "../common/json-snapshot";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";
import type { CreateStructureDto, StructureLineDto, UpdateStructureDto } from "./dto/structure.dto";
import {
  assertAcyclic,
  assertParentRevisionMutable,
  assertStructureDates,
  assertStructureEditable,
  assertStructureReleasable,
  assertStructureReviewable,
  assertUniqueSequences,
} from "./product-structure.policy";

type StructureWithContext = Prisma.ProductStructureGetPayload<{
  include: { lines: { orderBy: { sequence: "asc" } }; parentRevision: { include: { product: true } } };
}>;
type StructureWithLines = Prisma.ProductStructureGetPayload<{
  include: { lines: { orderBy: { sequence: "asc" } } };
}>;

@Injectable()
export class StructuresService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(parentRevisionId: string, context: ActorContext): Promise<StructureWithLines[]> {
    await this.revision(parentRevisionId, context);
    return this.prisma.productStructure.findMany({
      where: { parentRevisionId },
      include: { lines: { orderBy: { sequence: "asc" } } },
      orderBy: { structureVersion: "asc" },
    });
  }

  async get(id: string, context: ActorContext): Promise<StructureWithLines> {
    return this.publicStructure(await this.getWithContext(id, context));
  }

  async create(parentRevisionId: string, dto: CreateStructureDto, context: ActorContext): Promise<StructureWithLines> {
    const parent = await this.revision(parentRevisionId, context);
    assertParentRevisionMutable(parent.status);
    const effectiveFrom = this.date(dto.effectiveFrom);
    const effectiveTo = this.optionalDate(dto.effectiveTo);
    assertStructureDates(effectiveFrom, effectiveTo);
    await this.validateLines(parent.productId, dto.lines, context.companyCode);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const structure = await tx.productStructure.create({
          data: {
            id: uuidv7(),
            parentRevisionId,
            structureVersion: dto.structureVersion,
            effectiveFrom,
            effectiveTo,
            legacyMdmBomId: dto.legacyMdmBomId,
            createdBy: context.actorId,
            lines: { create: this.lineData(dto.lines) },
          },
          include: { lines: { orderBy: { sequence: "asc" } } },
        });
        await this.audit.record({
          ...context,
          action: "STRUCTURE_CREATED",
          resource: "ProductStructure",
          resourceId: structure.id,
          after: jsonSnapshot(structure),
        }, tx);
        return structure;
      });
    } catch (error) {
      this.rethrowConflict(error, "Structure Version already exists for the Parent Revision");
    }
  }

  async update(id: string, version: number, dto: UpdateStructureDto, context: ActorContext): Promise<StructureWithLines> {
    if (Object.keys(dto).length === 0) throw this.conflict("Structure update requires at least one field", 400);
    const current = await this.getWithContext(id, context);
    assertParentRevisionMutable(current.parentRevision.status);
    assertStructureEditable(current.status);
    const effectiveFrom = dto.effectiveFrom === undefined ? current.effectiveFrom : this.date(dto.effectiveFrom);
    const effectiveTo = dto.effectiveTo === undefined ? current.effectiveTo : this.optionalDate(dto.effectiveTo);
    assertStructureDates(effectiveFrom, effectiveTo);
    if (dto.lines) {
      await this.validateLines(current.parentRevision.productId, dto.lines, context.companyCode, id);
    }

    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.productStructure.updateMany({
        where: { id, version, status: StructureStatus.DRAFT },
        data: { effectiveFrom, effectiveTo, version: { increment: 1 }, updatedAt: new Date() },
      });
      if (changed.count !== 1) throw this.conflict("Structure Version or state conflict");
      if (dto.lines) {
        await tx.productStructureLine.deleteMany({ where: { structureId: id } });
        await tx.productStructureLine.createMany({
          data: this.lineData(dto.lines).map((line) => ({ ...line, structureId: id })),
        });
      }
      const structure = await tx.productStructure.findUniqueOrThrow({
        where: { id },
        include: { lines: { orderBy: { sequence: "asc" } } },
      });
      await this.audit.record({
        ...context,
        action: "STRUCTURE_UPDATED",
        resource: "ProductStructure",
        resourceId: id,
        before: jsonSnapshot(this.publicStructure(current)),
        after: jsonSnapshot(structure),
      }, tx);
      return structure;
    });
  }

  async submit(id: string, context: ActorContext): Promise<StructureWithLines> {
    const current = await this.getWithContext(id, context);
    assertParentRevisionMutable(current.parentRevision.status);
    assertStructureEditable(current.status);
    await this.validateLines(
      current.parentRevision.productId,
      current.lines.map((line) => this.inputLine(line)),
      context.companyCode,
      id,
    );

    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.productStructure.updateMany({
        where: { id, status: StructureStatus.DRAFT },
        data: {
          status: StructureStatus.IN_REVIEW,
          submittedBy: context.actorId,
          submittedAt: new Date(),
          version: { increment: 1 },
          updatedAt: new Date(),
        },
      });
      if (changed.count !== 1) throw this.conflict("Structure state conflict");
      const structure = await tx.productStructure.findUniqueOrThrow({
        where: { id },
        include: { lines: { orderBy: { sequence: "asc" } } },
      });
      await this.audit.record({
        ...context,
        action: "STRUCTURE_SUBMITTED",
        resource: "ProductStructure",
        resourceId: id,
        before: jsonSnapshot(this.publicStructure(current)),
        after: jsonSnapshot(structure),
      }, tx);
      return structure;
    });
  }

  async review(id: string, comment: string, context: ActorContext): Promise<StructureWithLines> {
    const current = await this.getWithContext(id, context);
    assertParentRevisionMutable(current.parentRevision.status);
    assertStructureReviewable(current, context.actorId);
    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.productStructure.updateMany({
        where: { id, status: StructureStatus.IN_REVIEW, reviewedAt: null },
        data: {
          reviewedBy: context.actorId,
          reviewedAt: new Date(),
          reviewComment: comment,
          version: { increment: 1 },
          updatedAt: new Date(),
        },
      });
      if (changed.count !== 1) throw this.conflict("Structure review state conflict");
      const structure = await tx.productStructure.findUniqueOrThrow({
        where: { id },
        include: { lines: { orderBy: { sequence: "asc" } } },
      });
      await this.audit.record({
        ...context,
        action: "STRUCTURE_REVIEWED",
        resource: "ProductStructure",
        resourceId: id,
        reason: comment,
        before: jsonSnapshot(this.publicStructure(current)),
        after: jsonSnapshot(structure),
      }, tx);
      return structure;
    });
  }

  async release(id: string, comment: string, context: ActorContext): Promise<StructureWithLines> {
    const current = await this.getWithContext(id, context);
    assertStructureReleasable(current, current.parentRevision.status, context.actorId);
    await this.validateLines(
      current.parentRevision.productId,
      current.lines.map((line) => this.inputLine(line)),
      context.companyCode,
      id,
    );
    const resolved = await this.resolveComponentRevisions(current.lines, context.companyCode);

    return this.prisma.$transaction(async (tx) => {
      const parent = await tx.itemRevision.findUniqueOrThrow({ where: { id: current.parentRevisionId } });
      if (parent.status !== RevisionStatus.IN_REVIEW) throw this.conflict("Parent Revision state conflict");
      const validRevisions = await tx.itemRevision.count({
        where: { id: { in: [...resolved.values()] }, status: RevisionStatus.RELEASED },
      });
      if (validRevisions !== new Set(resolved.values()).size) {
        throw this.conflict("Component Revision changed before Structure Release");
      }

      const previous = await tx.productStructure.findMany({
        where: { parentRevisionId: current.parentRevisionId, status: StructureStatus.RELEASED },
      });
      if (previous.length > 1) throw this.conflict("Multiple Released Structures exist for the Parent Revision");
      const releasedAt = new Date();
      let previousAfter = null;
      if (previous[0]) {
        const superseded = await tx.productStructure.updateMany({
          where: { id: previous[0].id, status: StructureStatus.RELEASED },
          data: { status: StructureStatus.SUPERSEDED, version: { increment: 1 }, updatedAt: releasedAt },
        });
        if (superseded.count !== 1) throw this.conflict("Current Structure Supersede conflict");
        previousAfter = await tx.productStructure.findUniqueOrThrow({ where: { id: previous[0].id } });
      }

      for (const line of current.lines) {
        await tx.productStructureLine.update({
          where: { id: line.id },
          data: { componentRevisionId: resolved.get(line.id)! },
        });
      }
      const claimed = await tx.productStructure.updateMany({
        where: { id, status: StructureStatus.IN_REVIEW, reviewedAt: current.reviewedAt },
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
      const structure = await tx.productStructure.findUniqueOrThrow({
        where: { id },
        include: { lines: { orderBy: { sequence: "asc" } } },
      });
      await this.audit.record({
        ...context,
        action: "STRUCTURE_RELEASED",
        resource: "ProductStructure",
        resourceId: id,
        reason: comment,
        before: jsonSnapshot(this.publicStructure(current)),
        after: jsonSnapshot(structure),
      }, tx);
      if (previous[0] && previousAfter) {
        await this.audit.record({
          ...context,
          action: "STRUCTURE_SUPERSEDED",
          resource: "ProductStructure",
          resourceId: previous[0].id,
          reason: comment,
          before: jsonSnapshot(previous[0]),
          after: jsonSnapshot(previousAfter),
        }, tx);
      }
      return structure;
    });
  }

  async whereUsed(productId: string, context: ActorContext) {
    await this.product(productId, context);
    const lines = await this.prisma.productStructureLine.findMany({
      where: {
        structure: {
          status: { not: StructureStatus.SUPERSEDED },
          parentRevision: { product: { companyCode: context.companyCode } },
        },
      },
      include: { structure: { include: { parentRevision: true } } },
      orderBy: [{ structureId: "asc" }, { sequence: "asc" }],
    });
    const parents = new Map<string, Set<string>>();
    for (const line of lines) {
      const parentId = line.structure.parentRevision.productId;
      const values = parents.get(line.componentProductId) ?? new Set<string>();
      values.add(parentId);
      parents.set(line.componentProductId, values);
    }

    const byStructure = new Map<string, (typeof lines)[number]>();
    for (const line of lines) {
      if (line.componentProductId === productId && !byStructure.has(line.structureId)) byStructure.set(line.structureId, line);
    }
    return [...byStructure.values()].map((line) => {
      const parentProductId = line.structure.parentRevision.productId;
      return {
        parentProductId,
        parentRevisionId: line.structure.parentRevisionId,
        structureId: line.structureId,
        paths: this.upperPaths(productId, parentProductId, parents),
      };
    });
  }

  private async validateLines(
    parentProductId: string,
    lines: StructureLineDto[],
    companyCode: string,
    excludeStructureId?: string,
  ): Promise<void> {
    assertUniqueSequences(lines);
    const productIds = [...new Set(lines.map((line) => line.componentProductId))];
    const products = await this.prisma.product.findMany({ where: { id: { in: productIds }, companyCode }, select: { id: true } });
    if (products.length !== productIds.length) throw this.conflict("Component Product not found in the caller company");

    const revisionIds = [...new Set(lines.flatMap((line) => line.componentRevisionId ? [line.componentRevisionId] : []))];
    if (revisionIds.length) {
      const revisions = await this.prisma.itemRevision.findMany({
        where: { id: { in: revisionIds }, product: { companyCode } },
        select: { id: true, productId: true },
      });
      const byId = new Map(revisions.map((revision) => [revision.id, revision.productId]));
      if (lines.some((line) => line.componentRevisionId && byId.get(line.componentRevisionId) !== line.componentProductId)) {
        throw this.conflict("Component Revision must belong to the selected Component Product");
      }
    }

    const existing = await this.prisma.productStructureLine.findMany({
      where: {
        structure: {
          id: excludeStructureId ? { not: excludeStructureId } : undefined,
          status: { not: StructureStatus.SUPERSEDED },
          parentRevision: { product: { companyCode } },
        },
      },
      select: {
        componentProductId: true,
        structure: { select: { parentRevision: { select: { productId: true } } } },
      },
    });
    assertAcyclic(parentProductId, productIds, existing.map((line) => ({
      parentProductId: line.structure.parentRevision.productId,
      componentProductId: line.componentProductId,
    })));
  }

  private async resolveComponentRevisions(lines: ProductStructureLine[], companyCode: string): Promise<Map<string, string>> {
    const productIds = [...new Set(lines.map((line) => line.componentProductId))];
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds }, companyCode },
      select: { id: true, currentRevisionId: true },
    });
    const byProduct = new Map(products.map((product) => [product.id, product]));
    const revisionIds = [...new Set(lines.flatMap((line) => {
      const revisionId = line.componentRevisionId ?? byProduct.get(line.componentProductId)?.currentRevisionId;
      return revisionId ? [revisionId] : [];
    }))];
    const revisions = await this.prisma.itemRevision.findMany({
      where: { id: { in: revisionIds }, status: RevisionStatus.RELEASED, product: { companyCode } },
      select: { id: true, productId: true },
    });
    const byRevision = new Map(revisions.map((revision) => [revision.id, revision]));
    const resolved = new Map<string, string>();
    for (const line of lines) {
      const revisionId = line.componentRevisionId ?? byProduct.get(line.componentProductId)?.currentRevisionId;
      if (!revisionId || byRevision.get(revisionId)?.productId !== line.componentProductId) {
        throw this.conflict("Each Component requires a Released Revision of the same Product");
      }
      resolved.set(line.id, revisionId);
    }
    return resolved;
  }

  private upperPaths(
    targetId: string,
    directParentId: string,
    parents: Map<string, Set<string>>,
  ): string[][] {
    const paths: string[][] = [];
    const visit = (current: string, path: string[], visited: Set<string>) => {
      const nextPath = [...path, current];
      paths.push(nextPath);
      for (const parent of parents.get(current) ?? []) {
        if (!visited.has(parent)) visit(parent, nextPath, new Set([...visited, parent]));
      }
    };
    visit(directParentId, [targetId], new Set([targetId, directParentId]));
    return paths;
  }

  private async revision(id: string, context: ActorContext) {
    const revision = await this.prisma.itemRevision.findFirst({
      where: { id, product: { companyCode: context.companyCode } },
      include: { product: true },
    });
    if (!revision) throw this.notFound("Parent Revision");
    return revision;
  }

  private async product(id: string, context: ActorContext) {
    const product = await this.prisma.product.findFirst({ where: { id, companyCode: context.companyCode } });
    if (!product) throw this.notFound("Product");
    return product;
  }

  private async getWithContext(id: string, context: ActorContext): Promise<StructureWithContext> {
    const structure = await this.prisma.productStructure.findFirst({
      where: { id, parentRevision: { product: { companyCode: context.companyCode } } },
      include: { lines: { orderBy: { sequence: "asc" } }, parentRevision: { include: { product: true } } },
    });
    if (!structure) throw this.notFound("Structure");
    return structure;
  }

  private publicStructure(structure: StructureWithContext): StructureWithLines {
    const { parentRevision: _parentRevision, ...value } = structure;
    return value;
  }

  private lineData(lines: StructureLineDto[]) {
    return lines.map((line) => ({
      id: uuidv7(),
      sequence: line.sequence,
      componentProductId: line.componentProductId,
      componentRevisionId: line.componentRevisionId,
      quantity: line.quantity,
      scrapRate: line.scrapRate ?? "0",
      note: line.note,
    }));
  }

  private inputLine(line: ProductStructureLine): StructureLineDto {
    return {
      sequence: line.sequence,
      componentProductId: line.componentProductId,
      componentRevisionId: line.componentRevisionId ?? undefined,
      quantity: line.quantity.toString(),
      scrapRate: line.scrapRate.toString(),
      note: line.note ?? undefined,
    };
  }

  private date(value: string): Date {
    return new Date(`${value}T00:00:00.000Z`);
  }

  private optionalDate(value?: string): Date | undefined {
    return value ? this.date(value) : undefined;
  }

  private notFound(resource: string): ProblemException {
    return new ProblemException({
      type: "https://ax.example/problems/structure-not-found",
      title: `${resource} not found`,
      status: 404,
    });
  }

  private conflict(detail: string, status = 409): ProblemException {
    return new ProblemException({
      type: "https://ax.example/problems/structure-conflict",
      title: status === 400 ? "Invalid Structure update" : "Structure conflict",
      status,
      detail,
    });
  }

  private rethrowConflict(error: unknown, detail: string): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw this.conflict(detail);
    throw error;
  }
}
