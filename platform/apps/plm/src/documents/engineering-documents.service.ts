// Engineering Document 메타데이터(외부 저장소 URI·SHA-256)와 리비전 특별특성(CC/SC/KPC)을 관리한다.
import { Injectable } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import {
  DocumentStatus,
  Prisma,
  RevisionStatus,
  type EngineeringDocument,
  type SpecialCharacteristic,
} from "../../node_modules/.prisma-plm/client";
import type { ActorContext } from "../auth/actor-context";
import { AuditService } from "../common/audit.service";
import { jsonSnapshot } from "../common/json-snapshot";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";
import type { CreateCharacteristicDto, CreateDocumentDto, ListDocumentsQuery } from "./dto/document.dto";

@Injectable()
export class EngineeringDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(context: ActorContext, query: ListDocumentsQuery = {}): Promise<EngineeringDocument[]> {
    return this.prisma.engineeringDocument.findMany({
      where: {
        companyCode: context.companyCode,
        productId: query.productId,
        revisionId: query.revisionId,
        status: query.status,
      },
      orderBy: [{ documentNo: "asc" }, { revision: "asc" }],
    });
  }

  async get(id: string, context: ActorContext): Promise<EngineeringDocument> {
    const doc = await this.prisma.engineeringDocument.findFirst({
      where: { id, companyCode: context.companyCode },
    });
    if (!doc) throw this.notFound("Engineering Document");
    return doc;
  }

  async create(dto: CreateDocumentDto, context: ActorContext): Promise<EngineeringDocument> {
    if (dto.productId) {
      const product = await this.prisma.product.findFirst({
        where: { id: dto.productId, companyCode: context.companyCode },
        select: { id: true },
      });
      if (!product) throw this.conflict("Product not found in caller company");
    }
    if (dto.revisionId) {
      const revision = await this.prisma.itemRevision.findFirst({
        where: { id: dto.revisionId, product: { companyCode: context.companyCode } },
        select: { id: true, productId: true },
      });
      if (!revision) throw this.conflict("Revision not found in caller company");
      if (dto.productId && revision.productId !== dto.productId) {
        throw this.conflict("revisionId does not belong to productId");
      }
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const doc = await tx.engineeringDocument.create({
          data: {
            id: uuidv7(),
            companyCode: context.companyCode,
            documentNo: dto.documentNo,
            revision: dto.revision,
            title: dto.title,
            storageUri: dto.storageUri,
            checksum: dto.checksum.toLowerCase(),
            mimeType: dto.mimeType,
            productId: dto.productId,
            revisionId: dto.revisionId,
            sourceSystem: dto.sourceSystem,
            sourceRefId: dto.sourceRefId,
            createdBy: context.actorId,
          },
        });
        await this.audit.record(
          {
            ...context,
            action: "ENGINEERING_DOCUMENT_CREATED",
            resource: "EngineeringDocument",
            resourceId: doc.id,
            after: jsonSnapshot(doc),
          },
          tx,
        );
        return doc;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw this.conflict("Document number and revision already exist in caller company");
      }
      throw error;
    }
  }

  async release(id: string, comment: string, context: ActorContext): Promise<EngineeringDocument> {
    const current = await this.get(id, context);
    if (current.status === DocumentStatus.RELEASED) {
      throw this.conflict("Released Engineering Document is immutable");
    }
    if (current.createdBy === context.actorId) {
      throw new ProblemException({
        type: "https://ax.example/problems/separation-of-duties",
        title: "Separation of duties violation",
        status: 403,
        detail: "The document author cannot release the same Engineering Document",
      });
    }

    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const claimed = await tx.engineeringDocument.updateMany({
        where: { id, companyCode: context.companyCode, status: { in: [DocumentStatus.DRAFT, DocumentStatus.IN_REVIEW] } },
        data: {
          status: DocumentStatus.RELEASED,
          releasedBy: context.actorId,
          releasedAt: now,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
      if (claimed.count !== 1) throw this.conflict("Engineering Document release state conflict");
      const doc = await tx.engineeringDocument.findUniqueOrThrow({ where: { id } });
      await this.audit.record(
        {
          ...context,
          action: "ENGINEERING_DOCUMENT_RELEASED",
          resource: "EngineeringDocument",
          resourceId: id,
          reason: comment,
          before: jsonSnapshot(current),
          after: jsonSnapshot(doc),
        },
        tx,
      );
      return doc;
    });
  }

  async listCharacteristics(revisionId: string, context: ActorContext): Promise<SpecialCharacteristic[]> {
    await this.requireRevision(revisionId, context.companyCode);
    return this.prisma.specialCharacteristic.findMany({
      where: { revisionId },
      orderBy: { code: "asc" },
    });
  }

  async addCharacteristic(
    revisionId: string,
    dto: CreateCharacteristicDto,
    context: ActorContext,
  ): Promise<SpecialCharacteristic> {
    const revision = await this.requireRevision(revisionId, context.companyCode);
    if (revision.status !== RevisionStatus.DRAFT) {
      throw this.conflict("Special characteristics can only be added while Revision is DRAFT");
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const item = await tx.specialCharacteristic.create({
          data: {
            id: uuidv7(),
            revisionId,
            code: dto.code,
            name: dto.name,
            category: dto.category,
            nominalValue: dto.nominalValue,
            lowerLimit: dto.lowerLimit,
            upperLimit: dto.upperLimit,
            unit: dto.unit,
            drawingRef: dto.drawingRef,
            createdBy: context.actorId,
          },
        });
        await this.audit.record(
          {
            ...context,
            action: "SPECIAL_CHARACTERISTIC_CREATED",
            resource: "ItemRevision",
            resourceId: revisionId,
            after: jsonSnapshot(item),
          },
          tx,
        );
        return item;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw this.conflict("Characteristic code already exists on this Revision");
      }
      throw error;
    }
  }

  private async requireRevision(revisionId: string, companyCode: string) {
    const revision = await this.prisma.itemRevision.findFirst({
      where: { id: revisionId, product: { companyCode } },
      select: { id: true, status: true },
    });
    if (!revision) throw this.notFound("Item Revision");
    return revision;
  }

  private notFound(resource: string): ProblemException {
    return new ProblemException({
      type: "https://ax.example/problems/document-not-found",
      title: `${resource} not found`,
      status: 404,
    });
  }

  private conflict(detail: string): ProblemException {
    return new ProblemException({
      type: "https://ax.example/problems/document-conflict",
      title: "Engineering Document conflict",
      status: 409,
      detail,
    });
  }
}
