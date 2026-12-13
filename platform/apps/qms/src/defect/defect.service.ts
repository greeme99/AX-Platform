// 불량 카탈로그 관리, 스캔 기반 일괄 NCR, NCR 증적 첨부, Pareto·추세 분석을 감사로그와 함께 수행한다.
import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma, Severity } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { loadAppConfig } from "../config/app-config";
import { assertFileSignature, validateUpload } from "../document/document.policy";
import { DocumentStorage, sha256 } from "../document/document.storage";
import { PrismaService } from "../prisma/prisma";
import type { AnalyticsQueryDto, BulkNcrDto, CreateCatalogItemDto, UpdateCatalogItemDto } from "./defect.dto";
import { analyticsRange, assertBulkReferences, assertCatalogCodes, attachmentStorageKey, MAX_ANALYTICS_ROWS, MAX_ATTACHMENTS_PER_NCR, paretoOf, trendOf, type AnalyticsRow } from "./defect.policy";

export type UploadedFile = { originalname: string; size: number; buffer: Buffer };
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const ATTACHMENT_FIELDS = { id: true, nonconformanceId: true, fileName: true, fileMime: true, fileSize: true, fileSha256: true, note: true, uploadedBy: true, uploadedByName: true, createdAt: true } as const;

@Injectable()
export class DefectService {
  private readonly maxBytes = loadAppConfig().documentMaxBytes;
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly storage: DocumentStorage) {}

  listCatalog(actor: ActorContext, kind?: string, includeInactive?: boolean) {
    return this.prisma.defectCatalogItem.findMany({ where: { companyCode: actor.companyCode, kind, ...(includeInactive ? {} : { active: true }) }, orderBy: [{ kind: "asc" }, { code: "asc" }] });
  }

  async createCatalogItem(actor: ActorContext, dto: CreateCatalogItemDto) {
    return this.prisma.$transaction(async (tx) => {
      const exists = await tx.defectCatalogItem.findUnique({ where: { companyCode_kind_code: { companyCode: actor.companyCode, kind: dto.kind, code: dto.code } } });
      if (exists) throw new ConflictException(`Catalog code ${dto.kind}/${dto.code} already exists`);
      const row = await tx.defectCatalogItem.create({ data: { id: uuidv7(), companyCode: actor.companyCode, kind: dto.kind, code: dto.code, name: dto.name, category: dto.category, createdBy: actor.actorId } }).catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`Catalog code ${dto.kind}/${dto.code} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "DefectCatalogItem", row.id, `${dto.kind}/${dto.code}`, tx);
      return row;
    });
  }

  // 코드 자체는 바꾸지 않는다(이미 NCR에 쓰였을 수 있음). 이름·분류·활성 여부만 고친다.
  async updateCatalogItem(actor: ActorContext, id: string, rawVersion: string | undefined, dto: UpdateCatalogItemDto) {
    const expected = parseVersion(rawVersion);
    if (dto.name === undefined && dto.category === undefined && dto.active === undefined) throw new BadRequestException("Nothing to update");
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.defectCatalogItem.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...dto, version: { increment: 1 } } });
      if (result.count !== 1) {
        const exists = await tx.defectCatalogItem.count({ where: { id, companyCode: actor.companyCode } });
        throw exists ? new ConflictException("Version conflict") : new NotFoundException("Catalog item not found");
      }
      const action = dto.active === false ? "DEACTIVATE" : dto.active === true ? "REACTIVATE" : "UPDATE";
      await this.platform.audit(actor, action, "DefectCatalogItem", id, JSON.stringify(dto), tx);
      return tx.defectCatalogItem.findUniqueOrThrow({ where: { id } });
    });
  }

  async assertCodes(companyCode: string, requested: { defectCodes?: string[]; defectLocation?: string }) {
    if (!requested.defectCodes?.length && !requested.defectLocation) return;
    const active = await this.prisma.defectCatalogItem.findMany({ where: { companyCode, active: true }, select: { kind: true, code: true } });
    assertCatalogCodes(requested, active);
  }

  // 다른 회사 검사 Lot을 NCR에 연결하지 못하게 한다(보안 검토 L4).
  async assertLot(companyCode: string, inspectionLotId?: string) {
    if (inspectionLotId && !(await this.prisma.inspectionLot.count({ where: { id: inspectionLotId, companyCode } }))) throw new UnprocessableEntityException("Inspection lot not found");
  }

  // 한 번 스캔한 여러 Serial·Lot에 같은 부적합을 원자적으로 발행한다. 하나라도 실패하면 아무것도 만들지 않는다.
  async bulkCreate(actor: ActorContext, dto: BulkNcrDto) {
    assertBulkReferences(dto.references);
    await this.assertCodes(actor.companyCode, dto);
    await this.assertLot(actor.companyCode, dto.inspectionLotId);
    const batchId = uuidv7();
    return this.prisma.$transaction(async (tx) => {
      const created = [];
      for (const reference of dto.references) {
        const row = await tx.nonconformance.create({ data: { id: uuidv7(), companyCode: actor.companyCode, sourceType: dto.sourceType, severity: dto.severity as Severity, description: dto.description, inspectionLotId: dto.inspectionLotId, affectedReference: reference as unknown as Prisma.InputJsonValue, defectCodes: dto.defectCodes ?? [], defectLocation: dto.defectLocation, quantity: dto.quantity, raisedBy: actor.actorId } });
        await this.platform.audit(actor, "CREATE", "Nonconformance", row.id, `bulk ${batchId}`, tx);
        await this.platform.event("com.ax.qms.nonconformance.raised.v1", { nonconformanceId: row.id, inspectionLotId: dto.inspectionLotId, companyCode: actor.companyCode }, tx);
        created.push(row);
      }
      return { batchId, count: created.length, nonconformances: created };
    }, { timeout: 30_000 });
  }

  private async ncrExists(actor: ActorContext, id: string) {
    const ncr = await this.prisma.nonconformance.findFirst({ where: { id, companyCode: actor.companyCode }, select: { id: true } });
    if (!ncr) throw new NotFoundException("Nonconformance not found");
  }

  async listAttachments(actor: ActorContext, ncrId: string) {
    await this.ncrExists(actor, ncrId);
    return this.prisma.ncrAttachment.findMany({ where: { nonconformanceId: ncrId, companyCode: actor.companyCode }, select: ATTACHMENT_FIELDS, orderBy: { createdAt: "asc" } });
  }

  // 종결된 NCR에도 첨부는 추가할 수 있다(사후 증적). 첨부는 지우지 않는다.
  // 같은 NCR에 같은 내용을 다시 올리면 기존 첨부를 돌려준다(멱등, 보안 검토 M4·L9). NCR당 개수 상한(M1).
  async attach(actor: ActorContext, ncrId: string, file: UploadedFile | undefined, note?: string) {
    if (!file) throw new UnprocessableEntityException("Multipart field 'file' is required");
    await this.ncrExists(actor, ncrId);
    const { name, mime, ext } = validateUpload(file.originalname, file.size, this.maxBytes);
    assertFileSignature(ext, file.buffer);
    const hash = sha256(file.buffer);
    const key = attachmentStorageKey(actor.companyCode, ncrId, hash);
    const existing = () => this.prisma.ncrAttachment.findFirst({ where: { nonconformanceId: ncrId, companyCode: actor.companyCode, fileSha256: hash }, select: ATTACHMENT_FIELDS });
    const same = await existing();
    if (same) return same;
    if ((await this.prisma.ncrAttachment.count({ where: { nonconformanceId: ncrId, companyCode: actor.companyCode } })) >= MAX_ATTACHMENTS_PER_NCR) throw new UnprocessableEntityException(`An NCR can have at most ${MAX_ATTACHMENTS_PER_NCR} attachments`);
    // ponytail: DB 반영이 실패해도 내용 주소 파일은 남긴다(같은 내용 재시도가 재사용, 동시 업로드 경합에서 남의 파일을 지우지 않음). 고아 파일 정리는 O3 백업·정리 작업에서 한다.
    await this.storage.write(key, file.buffer);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.ncrAttachment.create({ data: { id: uuidv7(), companyCode: actor.companyCode, nonconformanceId: ncrId, fileName: name, fileMime: mime, fileSize: file.size, fileSha256: hash, storageKey: key, note, uploadedBy: actor.actorId, uploadedByName: actor.name }, select: ATTACHMENT_FIELDS });
        await this.platform.audit(actor, "ATTACH", "Nonconformance", ncrId, `${name} sha256=${hash}`, tx);
        return row;
      });
    } catch (error) {
      if (isUniqueViolation(error)) return (await existing())!;
      throw error;
    }
  }

  async download(actor: ActorContext, attachmentId: string) {
    const row = await this.prisma.ncrAttachment.findFirst({ where: { id: attachmentId, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("Attachment not found");
    const buffer = await this.storage.read(row.storageKey).catch(() => { throw new ConflictException("Attachment file is missing from storage"); });
    if (sha256(buffer) !== row.fileSha256) throw new ConflictException("Attachment integrity check failed");
    return { buffer, fileName: row.fileName, mime: row.fileMime, sha256: row.fileSha256 };
  }

  // ponytail: 기간 내 NCR을 메모리에서 집계한다(최대 2년). 연 수십만 건 규모가 되면 SQL 집계 뷰(P11 BI)로 옮긴다.
  private async rows(actor: ActorContext, query: AnalyticsQueryDto) {
    const { start, end } = analyticsRange(query.from, query.to);
    const rows: AnalyticsRow[] = await this.prisma.nonconformance.findMany({ where: { companyCode: actor.companyCode, createdAt: { gte: start, lte: end }, sourceType: query.sourceType }, select: { defectCodes: true, defectLocation: true, sourceType: true, severity: true, quantity: true, createdAt: true }, take: MAX_ANALYTICS_ROWS + 1 });
    if (rows.length > MAX_ANALYTICS_ROWS) throw new UnprocessableEntityException(`More than ${MAX_ANALYTICS_ROWS} NCRs in range; narrow the period`);
    return { rows, start, end };
  }

  async pareto(actor: ActorContext, query: AnalyticsQueryDto) {
    const groupBy = query.groupBy ?? "defectCode";
    const { rows, start, end } = await this.rows(actor, query);
    const catalog = groupBy === "defectCode" || groupBy === "defectLocation" ? await this.prisma.defectCatalogItem.findMany({ where: { companyCode: actor.companyCode, kind: groupBy === "defectCode" ? "DEFECT" : "LOCATION" }, select: { code: true, name: true } }) : [];
    return { groupBy, from: start.toISOString(), to: end.toISOString(), total: rows.length, items: paretoOf(rows, groupBy, Object.fromEntries(catalog.map((item) => [item.code, item.name]))) };
  }

  async trend(actor: ActorContext, query: AnalyticsQueryDto) {
    const bucket = query.bucket ?? "week";
    const { rows, start, end } = await this.rows(actor, query);
    return { bucket, from: start.toISOString(), to: end.toISOString(), total: rows.length, points: trendOf(rows, bucket, start, end) };
  }
}
