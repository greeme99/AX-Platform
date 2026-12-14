// 고객 포털(DEC-QMS-WEB-050-2). 고객 코드는 토큰 클레임에서만 받고, 마스터에 없으면 404·포털 미사용/비활성이면 403.
// 타 고객 불만은 404라 존재 여부가 드러나지 않는다. 응답은 허용 목록 필드만 내보낸다(사내 연결·담당자·8D 내용은 3단계에서 공개 처리한 것만). 포털은 포털로 접수한 불만(channel=PORTAL)만 본다 — 사내 등록 불만의 내부 메모 노출 방지.
// ponytail: 심각도는 고객이 제안한 값을 그대로 쓴다(재분류 기능 없음) — 심각도 상향은 사내 SLA만 짧게 만든다. 사내 재분류는 필요 시 후속.
import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService } from "../common/platform";
import { assertFileSignature, validateUpload } from "../document/document.policy";
import { DocumentStorage, sha256 } from "../document/document.storage";
import { assertPortalExtension, complaintAttachmentKey, MAX_ATTACHMENTS_PER_COMPLAINT, MAX_OPEN_PORTAL_COMPLAINTS, PORTAL_MAX_BYTES } from "../portal/portal.policy";
import { PrismaService } from "../prisma/prisma";
import { parseVersion } from "../common/platform";
import type { CustomerSummaryDto, PortalComplaintDto } from "./customer.dto";
import { assertDisclosable, type CustomerSummary, type Sla, slaDue } from "./customer.policy";

export type CustomerWho = { companyCode: string; customerCode: string; actorId: string; name?: string };
export type UploadedComplaintFile = { originalname: string; size: number; buffer: Buffer };
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const PORTAL_FILE = { id: true, fileName: true, fileMime: true, fileSize: true, fileSha256: true, note: true, createdAt: true } as const;
const INTERNAL_FILE = { ...PORTAL_FILE, complaintId: true, uploadedBy: true, uploadedByName: true } as const;
const VIEW = { id: true, complaintNo: true, customerReference: true, lotNo: true, quantity: true, description: true, severity: true, receivedAt: true, status: true, channel: true, version: true, stages: true, customerSummary: true, disclosedAt: true, confirmedAt: true, reopenCount: true } as const;
const STAGE_COUNT = 9; // D0~D8
const PORTAL_VISIBLE: Prisma.ComplaintWhereInput = { OR: [{ channel: "PORTAL" }, { disclosedAt: { not: null } }] };

@Injectable()
export class CustomerPortalService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly storage: DocumentStorage) {}

  private actor(who: CustomerWho): ActorContext { return { actorId: who.actorId, companyCode: who.companyCode, roles: [], name: who.name }; }
  private async own(who: CustomerWho) {
    const c = await this.prisma.customer.findFirst({ where: { companyCode: who.companyCode, code: who.customerCode }, select: { id: true, code: true, name: true, portalEnabled: true, active: true, contactEmail: true, sla: true } });
    if (!c) throw new NotFoundException("Customer not found");
    if (!c.portalEnabled || !c.active) throw new ForbiddenException("Customer portal access is not enabled");
    return c;
  }
  private async ownComplaint(who: CustomerWho, id: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const row = await db.complaint.findFirst({ where: { id, companyCode: who.companyCode, customerCode: who.customerCode, channel: "PORTAL" }, select: { id: true, status: true, complaintNo: true } });
    if (!row) throw new NotFoundException("Complaint not found");
    return row;
  }

  // 포털 보기: 허용 목록 필드만. 내부 단계 내용·담당자·연결은 숨기고 진행 개수·SLA 기한·공개된 8D 요약만 보인다.
  // 사내 등록 불만은 '고객 공개' 처리된 것만 보이며 그때는 내부 설명 대신 요약의 problem을 설명으로 쓴다.
  private view(row: { id: string; complaintNo: string; customerReference: string | null; lotNo: string | null; quantity: Prisma.Decimal | null; description: string; severity: "MINOR" | "MAJOR" | "CRITICAL"; receivedAt: Date; status: string; channel: string; version: number; stages: unknown; customerSummary: unknown; disclosedAt: Date | null; confirmedAt: Date | null; reopenCount: number }, sla: Sla) {
    const summary = row.disclosedAt ? (row.customerSummary as CustomerSummary | null) : null;
    const days = sla[row.severity];
    return {
      id: row.id, complaintNo: row.complaintNo, customerReference: row.customerReference, lotNo: row.lotNo, quantity: row.quantity,
      description: row.channel === "PORTAL" ? row.description : (summary?.problem ?? ""),
      severity: row.severity, receivedAt: row.receivedAt, status: row.status, version: row.version,
      stagesCompleted: Object.keys((row.stages ?? {}) as object).length, stagesTotal: STAGE_COUNT, confirmedAt: row.confirmedAt, reopenCount: row.reopenCount,
      due: { respondBy: slaDue(row.receivedAt, days.respondDays), containBy: slaDue(row.receivedAt, days.containDays), reportBy: slaDue(row.receivedAt, days.reportDays) },
      customerSummary: summary ? { problem: summary.problem, containment: summary.containment, rootCause: summary.rootCause, correctiveAction: summary.correctiveAction, disclosedAt: row.disclosedAt } : null,
    };
  }

  async profile(who: CustomerWho) { const { code, name, contactEmail, sla } = await this.own(who); return { code, name, contactEmail, sla }; }

  async list(who: CustomerWho) {
    const c = await this.own(who);
    return this.prisma.complaint.findMany({ where: { companyCode: who.companyCode, customerCode: who.customerCode, ...PORTAL_VISIBLE }, select: VIEW, orderBy: { receivedAt: "desc" }, take: 200 }).then((rows) => rows.map((r) => this.view(r, c.sla as unknown as Sla)));
  }
  async get(who: CustomerWho, id: string) {
    const c = await this.own(who);
    const row = await this.prisma.complaint.findFirst({ where: { id, companyCode: who.companyCode, customerCode: who.customerCode, ...PORTAL_VISIBLE }, select: VIEW });
    if (!row) throw new NotFoundException("Complaint not found");
    return this.view(row, c.sla as unknown as Sla);
  }

  async create(who: CustomerWho, dto: PortalComplaintDto) {
    const owner = await this.own(who);
    const complaintNo = `PC-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${randomBytes(4).toString("hex").toUpperCase()}`;
    return this.prisma.$transaction(async (tx) => {
      // 고객 행을 잠가 동시 접수의 상한 확인을 직렬화한다.
      await tx.customer.updateMany({ where: { companyCode: who.companyCode, code: who.customerCode }, data: { updatedAt: new Date() } });
      if (await tx.complaint.count({ where: { companyCode: who.companyCode, customerCode: who.customerCode, channel: "PORTAL", status: { not: "CLOSED" } } }) >= MAX_OPEN_PORTAL_COMPLAINTS) throw new UnprocessableEntityException(`At most ${MAX_OPEN_PORTAL_COMPLAINTS} portal complaints can be open at once`);
      const row = await tx.complaint.create({
        data: { id: uuidv7(), companyCode: who.companyCode, complaintNo, customerCode: who.customerCode, customerReference: dto.customerReference, lotNo: dto.lotNo, description: dto.description, quantity: dto.quantity, severity: dto.severity as "MINOR" | "MAJOR" | "CRITICAL", receivedAt: new Date(), channel: "PORTAL", createdBy: who.actorId },
        select: VIEW,
      }).catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException("Complaint number collision; retry") : error; });
      await this.platform.audit(this.actor(who), "CREATE", "Complaint", row.id, `${complaintNo} (portal)`, tx, { after: { complaintNo, customerCode: who.customerCode, severity: dto.severity, channel: "PORTAL" } });
      return this.view(row, owner.sla as unknown as Sla);
    });
  }

  // ── 첨부 ──
  async listFiles(who: CustomerWho, complaintId: string) {
    await this.own(who);
    await this.ownComplaint(who, complaintId);
    return this.prisma.complaintAttachment.findMany({ where: { complaintId, companyCode: who.companyCode }, select: PORTAL_FILE, orderBy: { createdAt: "asc" } });
  }
  async attach(who: CustomerWho, complaintId: string, file: UploadedComplaintFile | undefined, note?: string) {
    if (!file) throw new UnprocessableEntityException("Multipart field 'file' is required");
    await this.own(who);
    const c = await this.ownComplaint(who, complaintId);
    if (c.status === "CLOSED") throw new ConflictException("Complaint is closed; evidence can no longer be added");
    const { name, mime, ext } = validateUpload(file.originalname, file.size, PORTAL_MAX_BYTES);
    assertPortalExtension(ext);
    assertFileSignature(ext, file.buffer);
    const hash = sha256(file.buffer);
    const key = complaintAttachmentKey(who.companyCode, complaintId, hash);
    const existing = () => this.prisma.complaintAttachment.findFirst({ where: { complaintId, companyCode: who.companyCode, fileSha256: hash }, select: PORTAL_FILE });
    const same = await existing();
    if (same) return same;
    // 개수 상한은 쓰기 전에 사전 확인(상한 초과 업로드가 저장소를 채우지 않게). 최종 확인은 행 잠금 안에서 한다.
    if ((await this.prisma.complaintAttachment.count({ where: { complaintId, companyCode: who.companyCode } })) >= MAX_ATTACHMENTS_PER_COMPLAINT) throw new UnprocessableEntityException(`A complaint can have at most ${MAX_ATTACHMENTS_PER_COMPLAINT} attachments`);
    // ponytail: 같은 내용을 동시에 올린 다른 요청이 같은 키를 쓰는 짧은 경합에서는 파일이 사라질 수 있다(내용 주소라 재업로드로 복구, 다운로드는 해시·존재 검사로 409).
    await this.storage.write(key, file.buffer);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const locked = await tx.complaint.updateMany({ where: { id: complaintId, companyCode: who.companyCode, customerCode: who.customerCode, status: { not: "CLOSED" } }, data: { updatedAt: new Date() } });
        if (locked.count !== 1) throw new ConflictException("Complaint is closed; evidence can no longer be added");
        if ((await tx.complaintAttachment.count({ where: { complaintId, companyCode: who.companyCode } })) >= MAX_ATTACHMENTS_PER_COMPLAINT) throw new UnprocessableEntityException(`A complaint can have at most ${MAX_ATTACHMENTS_PER_COMPLAINT} attachments`);
        const row = await tx.complaintAttachment.create({ data: { id: uuidv7(), companyCode: who.companyCode, complaintId, fileName: name, fileMime: mime, fileSize: file.size, fileSha256: hash, storageKey: key, note, uploadedBy: who.actorId, uploadedByName: who.name }, select: PORTAL_FILE });
        await this.platform.audit(this.actor(who), "ATTACH", "Complaint", complaintId, `${name} sha256=${hash}`, tx);
        return row;
      });
    } catch (error) {
      if (isUniqueViolation(error)) return (await existing())!;
      // 내용 주소 파일이라 같은 해시를 참조하는 행이 없을 때만 지운다(경합한 다른 업로드의 파일은 남긴다).
      if (!(await this.prisma.complaintAttachment.count({ where: { storageKey: key } }))) await this.storage.remove(key).catch(() => undefined);
      throw error;
    }
  }

  // ── 사내 ──
  async listFilesInternal(actor: ActorContext, complaintId: string) {
    if (!(await this.prisma.complaint.count({ where: { id: complaintId, companyCode: actor.companyCode } }))) throw new NotFoundException("Complaint not found");
    return this.prisma.complaintAttachment.findMany({ where: { complaintId, companyCode: actor.companyCode }, select: INTERNAL_FILE, orderBy: { createdAt: "asc" } });
  }
  async download(actor: ActorContext, attachmentId: string) {
    const row = await this.prisma.complaintAttachment.findFirst({ where: { id: attachmentId, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("Attachment not found");
    const buffer = await this.storage.read(row.storageKey).catch(() => { throw new ConflictException("Attachment file is missing from storage"); });
    if (sha256(buffer) !== row.fileSha256) throw new ConflictException("Attachment integrity check failed");
    await this.platform.audit(actor, "DOWNLOAD", "Complaint", row.complaintId, `${row.fileName} sha256=${row.fileSha256}`);
    return { buffer, fileName: row.fileName, mime: row.fileMime, sha256: row.fileSha256 };
  }

  // ── 고객용 8D 요약 작성·공개(사내, DEC-QMS-WEB-050-3) ──
  // 저장은 qms:engineer(작성자 = 저장한 사람), 공개는 qms:approver이며 작성자와 달라야 한다. 공개 후에는 요약을 고칠 수 없다.
  async saveSummary(actor: ActorContext, id: string, rawVersion: string | undefined, dto: CustomerSummaryDto) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.complaint.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!row) throw new NotFoundException("Complaint not found");
      if (row.disclosedAt) throw new ConflictException("The customer summary is already disclosed and can no longer be changed");
      if (row.version !== expected) throw new ConflictException("Version conflict");
      const summary: CustomerSummary = { problem: dto.problem, containment: dto.containment, rootCause: dto.rootCause, correctiveAction: dto.correctiveAction, preparedBy: actor.actorId, preparedAt: new Date().toISOString() };
      const result = await tx.complaint.updateMany({ where: { id, companyCode: actor.companyCode, version: expected, disclosedAt: null }, data: { customerSummary: summary as unknown as Prisma.InputJsonValue, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, "UPDATE", "Complaint", id, "customer summary", tx, { after: { customerSummary: summary } });
      return tx.complaint.findFirstOrThrow({ where: { id, companyCode: actor.companyCode } });
    });
  }
  async disclose(actor: ActorContext, id: string, rawVersion: string | undefined) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.complaint.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!row) throw new NotFoundException("Complaint not found");
      if (row.version !== expected) throw new ConflictException("Version conflict");
      assertDisclosable(row.customerSummary as CustomerSummary | null, row.disclosedAt, actor.actorId);
      const result = await tx.complaint.updateMany({ where: { id, companyCode: actor.companyCode, version: expected, disclosedAt: null }, data: { disclosedAt: new Date(), disclosedBy: actor.actorId, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, "DISCLOSE", "Complaint", id, "customer disclosure", tx);
      return tx.complaint.findFirstOrThrow({ where: { id, companyCode: actor.companyCode } });
    });
  }
}
