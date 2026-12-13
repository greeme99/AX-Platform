// R1.2 RoHS/REACH EBOM 자동 롤업 및 R1.3 EOL/대체부품·공용부품 탐색을 제공한다.
import { Injectable } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import {
  ComplianceStatus,
  LifecycleRisk,
  ProductStatus,
  StructureStatus,
  type PartCompliance,
} from "../../node_modules/.prisma-plm/client";
import type { ActorContext } from "../auth/actor-context";
import { AuditService } from "../common/audit.service";
import { jsonSnapshot } from "../common/json-snapshot";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";
import type { UpsertComplianceDto } from "./dto/compliance.dto";

export interface ComplianceRollupReport {
  revisionId: string;
  productId: string;
  componentCount: number;
  overallRohs: ComplianceStatus;
  overallReach: ComplianceStatus;
  overallLifecycleRisk: LifecycleRisk;
  flaggedComponents: {
    productId: string;
    rohsStatus: ComplianceStatus;
    reachStatus: ComplianceStatus;
    lifecycleRisk: LifecycleRisk;
    eolDate: Date | null;
    replacementProductId: string | null;
  }[];
}

export interface CommonPartCandidate {
  id: string;
  productCode: string;
  productName: string;
  productGroup: string | null;
  status: ProductStatus;
  rohsStatus: ComplianceStatus;
  lifecycleRisk: LifecycleRisk;
}

export function rollupComplianceStatus(statuses: ComplianceStatus[]): ComplianceStatus {
  if (statuses.length === 0) return ComplianceStatus.UNKNOWN;
  if (statuses.includes(ComplianceStatus.NON_COMPLIANT)) return ComplianceStatus.NON_COMPLIANT;
  if (statuses.includes(ComplianceStatus.UNKNOWN)) return ComplianceStatus.UNKNOWN;
  if (statuses.every((s) => s === ComplianceStatus.EXEMPT)) return ComplianceStatus.EXEMPT;
  return ComplianceStatus.COMPLIANT;
}

export function rollupLifecycleRisk(risks: LifecycleRisk[]): LifecycleRisk {
  if (risks.includes(LifecycleRisk.EOL)) return LifecycleRisk.EOL;
  if (risks.includes(LifecycleRisk.LTB)) return LifecycleRisk.LTB;
  if (risks.includes(LifecycleRisk.NRND)) return LifecycleRisk.NRND;
  return LifecycleRisk.ACTIVE;
}

@Injectable()
export class ComplianceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async get(productId: string, context: ActorContext): Promise<PartCompliance | null> {
    await this.requireProduct(productId, context.companyCode);
    return this.prisma.partCompliance.findFirst({ where: { productId, companyCode: context.companyCode } });
  }

  async upsert(productId: string, dto: UpsertComplianceDto, context: ActorContext): Promise<PartCompliance> {
    await this.requireProduct(productId, context.companyCode);
    if (dto.replacementProductId) {
      if (dto.replacementProductId === productId) {
        throw new ProblemException({
          type: "https://ax.example/problems/compliance-conflict",
          title: "Invalid replacement product",
          status: 409,
          detail: "replacementProductId cannot reference the same product",
        });
      }
      await this.requireProduct(dto.replacementProductId, context.companyCode);
    }

    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const record = await tx.partCompliance.upsert({
        where: { productId },
        create: {
          id: uuidv7(),
          companyCode: context.companyCode,
          productId,
          rohsStatus: dto.rohsStatus ?? ComplianceStatus.UNKNOWN,
          reachStatus: dto.reachStatus ?? ComplianceStatus.UNKNOWN,
          certificateRef: dto.certificateRef,
          certificateExpiresAt: dto.certificateExpiresAt ? new Date(`${dto.certificateExpiresAt}T00:00:00.000Z`) : undefined,
          lifecycleRisk: dto.lifecycleRisk ?? LifecycleRisk.ACTIVE,
          eolDate: dto.eolDate ? new Date(`${dto.eolDate}T00:00:00.000Z`) : undefined,
          replacementProductId: dto.replacementProductId,
          updatedBy: context.actorId,
          updatedAt: now,
        },
        update: {
          rohsStatus: dto.rohsStatus,
          reachStatus: dto.reachStatus,
          certificateRef: dto.certificateRef,
          certificateExpiresAt: dto.certificateExpiresAt !== undefined ? new Date(`${dto.certificateExpiresAt}T00:00:00.000Z`) : undefined,
          lifecycleRisk: dto.lifecycleRisk,
          eolDate: dto.eolDate !== undefined ? new Date(`${dto.eolDate}T00:00:00.000Z`) : undefined,
          replacementProductId: dto.replacementProductId,
          updatedBy: context.actorId,
          updatedAt: now,
        },
      });
      await this.audit.record(
        {
          ...context,
          action: "PART_COMPLIANCE_UPDATED",
          resource: "Product",
          resourceId: productId,
          after: jsonSnapshot(record),
        },
        tx,
      );
      return record;
    });
  }

  async rollupForRevision(revisionId: string, context: ActorContext): Promise<ComplianceRollupReport> {
    const revision = await this.prisma.itemRevision.findFirst({
      where: { id: revisionId, product: { companyCode: context.companyCode } },
      include: { product: true },
    });
    if (!revision) {
      throw new ProblemException({ type: "https://ax.example/problems/revision-not-found", title: "Revision not found", status: 404 });
    }
    const structures = await this.prisma.productStructure.findMany({
      where: { parentRevisionId: revisionId, status: { not: StructureStatus.SUPERSEDED } },
      include: { lines: true },
    });
    const componentIds = [...new Set(structures.flatMap((s) => s.lines.map((l) => l.componentProductId)))];
    const allIds = [revision.productId, ...componentIds];
    const records = await this.prisma.partCompliance.findMany({
      where: { companyCode: context.companyCode, productId: { in: allIds } },
    });
    const byProduct = new Map(records.map((r) => [r.productId, r]));

    const evaluated = allIds.map((pid) => {
      const rec = byProduct.get(pid);
      return {
        productId: pid,
        rohsStatus: rec?.rohsStatus ?? ComplianceStatus.UNKNOWN,
        reachStatus: rec?.reachStatus ?? ComplianceStatus.UNKNOWN,
        lifecycleRisk: rec?.lifecycleRisk ?? LifecycleRisk.ACTIVE,
        eolDate: rec?.eolDate ?? null,
        replacementProductId: rec?.replacementProductId ?? null,
      };
    });

    return {
      revisionId,
      productId: revision.productId,
      componentCount: componentIds.length,
      overallRohs: rollupComplianceStatus(evaluated.map((e) => e.rohsStatus)),
      overallReach: rollupComplianceStatus(evaluated.map((e) => e.reachStatus)),
      overallLifecycleRisk: rollupLifecycleRisk(evaluated.map((e) => e.lifecycleRisk)),
      flaggedComponents: evaluated.filter(
        (e) =>
          e.rohsStatus === ComplianceStatus.NON_COMPLIANT ||
          e.reachStatus === ComplianceStatus.NON_COMPLIANT ||
          e.lifecycleRisk === LifecycleRisk.EOL ||
          e.lifecycleRisk === LifecycleRisk.LTB,
      ),
    };
  }

  async findCommonParts(productId: string, context: ActorContext): Promise<CommonPartCandidate[]> {
    const target = await this.requireProduct(productId, context.companyCode);
    const candidates = await this.prisma.product.findMany({
      where: {
        companyCode: context.companyCode,
        id: { not: productId },
        productType: target.productType,
        ...(target.productGroup ? { productGroup: target.productGroup } : {}),
        status: { in: [ProductStatus.ACTIVE, ProductStatus.DRAFT] },
      },
      orderBy: { productCode: "asc" },
      take: 20,
    });
    const compliances = await this.prisma.partCompliance.findMany({
      where: { companyCode: context.companyCode, productId: { in: candidates.map((c) => c.id) } },
    });
    const byId = new Map(compliances.map((c) => [c.productId, c]));
    return candidates
      .filter((c) => byId.get(c.id)?.lifecycleRisk !== LifecycleRisk.EOL)
      .map((c) => ({
        id: c.id,
        productCode: c.productCode,
        productName: c.productName,
        productGroup: c.productGroup,
        status: c.status,
        rohsStatus: byId.get(c.id)?.rohsStatus ?? ComplianceStatus.UNKNOWN,
        lifecycleRisk: byId.get(c.id)?.lifecycleRisk ?? LifecycleRisk.ACTIVE,
      }));
  }

  private async requireProduct(productId: string, companyCode: string) {
    const product = await this.prisma.product.findFirst({ where: { id: productId, companyCode } });
    if (!product) {
      throw new ProblemException({ type: "https://ax.example/problems/product-not-found", title: "Product not found", status: 404 });
    }
    return product;
  }
}
