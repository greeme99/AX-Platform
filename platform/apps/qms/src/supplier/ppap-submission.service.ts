// 협력사 PPAP 제출 접수(DEC-QMS-WEB-049-8). 협력사(포털)가 초안을 만들고 요소별 파일을 올려 제출하면, 사내 승인자가 승인·조건부·반려한다.
// 반려하면 초안(DRAFT)으로 돌아가 같은 건을 고쳐 다시 제출한다(검토 이력은 남는다). 승인·조건부는 종결 상태.
// 포털 응답은 허용 목록 필드만 내보내고(등록자·검토자 ID·저장 경로 숨김), 파일 내려받기는 사내 역할 전용이다.
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { assertFileSignature, validateUpload } from "../document/document.policy";
import { DocumentStorage, sha256 } from "../document/document.storage";
import { assertPortalExtension, PORTAL_MAX_BYTES } from "../portal/portal.policy";
import { PrismaService } from "../prisma/prisma";
import { SupplierMessageService } from "./message.service";
import type { PpapCreateDto, PpapElementDto, PpapQueryDto, PpapReviewDto } from "./supplier.dto";
import { markNotApplicable, MAX_FILES_PER_ELEMENT, MAX_OPEN_PPAP, MAX_FILES_PER_PPAP, missingForSubmit, ppapFileKey, submissionElements, type SubmissionElement } from "./ppap-submission.policy";

type Who = { companyCode: string; supplierCode: string; actorId: string; name?: string };
type Tx = Prisma.TransactionClient;
type Review = { result: string; comment: string | null; reviewedAt: string; reviewedBy: string };
export type UploadedPpapFile = { originalname: string; size: number; buffer: Buffer };
const json = (value: unknown) => value as Prisma.InputJsonValue;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const FILE = { id: true, elementNo: true, fileName: true, fileMime: true, fileSize: true, fileSha256: true, note: true, createdAt: true } as const;
const RESULT_LABEL: Record<string, string> = { APPROVED: "승인", INTERIM: "조건부 승인", REJECTED: "반려" };

@Injectable()
export class SupplierPpapService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly storage: DocumentStorage, private readonly messages: SupplierMessageService) {}

  private portalActor(who: Who): ActorContext { return { actorId: who.actorId, companyCode: who.companyCode, roles: [], name: who.name }; }

  // 협력사에는 등록자·검토자 ID를 숨기고 검토 결과·사유만 보인다.
  private supplierView(row: { id: string; partNo: string; partRevision: string; level: number; reason: string; status: string; elements: unknown; reviews: unknown; submittedAt: Date | null; decidedAt: Date | null; version: number; createdAt: Date }, files: { id: string; elementNo: number; fileName: string; fileMime: string; fileSize: number; fileSha256: string; note: string | null; createdAt: Date }[]) {
    const { id, partNo, partRevision, level, reason, status, elements, submittedAt, decidedAt, version, createdAt } = row;
    return { id, partNo, partRevision, level, reason, status, elements, submittedAt, decidedAt, version, createdAt, files, reviews: (row.reviews as Review[]).map(({ result, comment, reviewedAt }) => ({ result, comment, reviewedAt })) };
  }

  // ── 협력사 포털 ──
  async create(who: Who, dto: PpapCreateDto) {
    // 열린(작성·검토 중) 제출이 너무 많으면 새로 만들 수 없다(무한 초안 방지).
    if ((await this.prisma.supplierPpap.count({ where: { companyCode: who.companyCode, supplierCode: who.supplierCode, status: { in: ["DRAFT", "SUBMITTED"] } } })) >= MAX_OPEN_PPAP) throw new UnprocessableEntityException(`At most ${MAX_OPEN_PPAP} open submissions per supplier`);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.supplierPpap.create({ data: { id: uuidv7(), companyCode: who.companyCode, supplierCode: who.supplierCode, partNo: dto.partNo, partRevision: dto.partRevision, level: dto.level, reason: dto.reason, elements: json(submissionElements(dto.level)), createdBy: who.actorId, createdByName: who.name } });
      await this.platform.audit(this.portalActor(who), "CREATE", "SupplierPpap", row.id, `${dto.partNo} ${dto.partRevision} L${dto.level}`, tx, { after: { status: "DRAFT" } });
      return this.supplierView(row, []);
    });
  }
  async listFor(who: Who) {
    const rows = await this.prisma.supplierPpap.findMany({ where: { companyCode: who.companyCode, supplierCode: who.supplierCode }, orderBy: { createdAt: "desc" }, take: 200 });
    return rows.map(({ id, partNo, partRevision, level, status, submittedAt, decidedAt, version }) => ({ id, partNo, partRevision, level, status, submittedAt, decidedAt, version }));
  }
  private async mine(who: Who, id: string, db: Tx | PrismaService = this.prisma) {
    const row = await db.supplierPpap.findFirst({ where: { id, companyCode: who.companyCode, supplierCode: who.supplierCode } });
    if (!row) throw new NotFoundException("PPAP submission not found");
    return row;
  }
  async getFor(who: Who, id: string) {
    const row = await this.mine(who, id);
    return this.supplierView(row, await this.prisma.supplierPpapFile.findMany({ where: { ppapId: id, companyCode: who.companyCode }, select: FILE, orderBy: { createdAt: "asc" } }));
  }

  // 해당 없음 표시·해제(DRAFT에서만).
  async setElement(who: Who, id: string, no: number, rawVersion: string | undefined, dto: PpapElementDto) {
    const expected = parseVersion(rawVersion);
    await this.prisma.$transaction(async (tx) => {
      const row = await this.mine(who, id, tx);
      if (row.status !== "DRAFT") throw new ConflictException(`PPAP submission is ${row.status}; only a draft can be edited`);
      const next = markNotApplicable(row.elements as SubmissionElement[], no, dto.notApplicable, dto.note);
      // 먼저 행을 갱신해 잠근 뒤(동시 업로드는 이 커밋을 기다린다) 파일 수를 확인한다. 파일이 있으면 롤백.
      const done = await tx.supplierPpap.updateMany({ where: { id, companyCode: who.companyCode, supplierCode: who.supplierCode, version: expected, status: "DRAFT" }, data: { elements: json(next), version: { increment: 1 } } });
      if (done.count !== 1) throw new ConflictException("Version conflict");
      if (dto.notApplicable && (await tx.supplierPpapFile.count({ where: { ppapId: id, elementNo: no } }))) throw new UnprocessableEntityException(`Element ${no} already has files; delete them first`);
      await this.platform.audit(this.portalActor(who), "ELEMENT", "SupplierPpap", id, `${no} ${dto.notApplicable ? "N/A" : "required"}`, tx);
    });
    return this.getFor(who, id);
  }

  async attach(who: Who, id: string, no: number, file: UploadedPpapFile | undefined, note?: string) {
    if (!file) throw new UnprocessableEntityException("Multipart field 'file' is required");
    const head = await this.mine(who, id);
    if (head.status !== "DRAFT") throw new ConflictException(`PPAP submission is ${head.status}; files can be added only to a draft`);
    const element = (head.elements as SubmissionElement[]).find((e) => e.no === no);
    if (!element) throw new UnprocessableEntityException(`Unknown PPAP element ${no}`);
    if (element.notApplicable) throw new UnprocessableEntityException(`Element ${no} is marked not applicable`);
    const { name, mime, ext } = validateUpload(file.originalname, file.size, PORTAL_MAX_BYTES);
    assertPortalExtension(ext);
    assertFileSignature(ext, file.buffer);
    const hash = sha256(file.buffer);
    const key = ppapFileKey(who.companyCode, id, hash);
    const existing = () => this.prisma.supplierPpapFile.findFirst({ where: { ppapId: id, elementNo: no, fileSha256: hash }, select: FILE });
    const same = await existing();
    if (same) return same;
    // 저장 전에 개수 상한을 먼저 본다(상한을 넘는 업로드가 디스크만 쓰지 않도록). 확정 검사는 아래 트랜잭션에서 한다.
    const have = await this.prisma.supplierPpapFile.groupBy({ by: ["elementNo"], where: { ppapId: id }, _count: { _all: true } });
    if (have.reduce((n, g) => n + g._count._all, 0) >= MAX_FILES_PER_PPAP || (have.find((g) => g.elementNo === no)?._count._all ?? 0) >= MAX_FILES_PER_ELEMENT) throw new UnprocessableEntityException("File limit reached");
    // ponytail: DB 반영 실패 시에도 내용 주소 파일은 남긴다(재시도가 재사용). 고아 파일 정리는 O3 백업·정리 작업에서 한다.
    await this.storage.write(key, file.buffer);
    try {
      return await this.prisma.$transaction(async (tx) => {
        // 제출 행을 잠가 제출 전환·동시 업로드·해당 없음 표시와 직렬화한다.
        const locked = await tx.supplierPpap.updateMany({ where: { id, companyCode: who.companyCode, supplierCode: who.supplierCode, status: "DRAFT" }, data: { updatedAt: new Date() } });
        if (locked.count !== 1) throw new ConflictException("PPAP submission is no longer a draft");
        const fresh = (await tx.supplierPpap.findFirstOrThrow({ where: { id }, select: { elements: true } })).elements as SubmissionElement[];
        if (fresh.find((e) => e.no === no)?.notApplicable) throw new UnprocessableEntityException(`Element ${no} is marked not applicable`);
        const all = await tx.supplierPpapFile.groupBy({ by: ["elementNo"], where: { ppapId: id }, _count: { _all: true } });
        if (all.reduce((n, g) => n + g._count._all, 0) >= MAX_FILES_PER_PPAP) throw new UnprocessableEntityException(`A submission can have at most ${MAX_FILES_PER_PPAP} files`);
        if ((all.find((g) => g.elementNo === no)?._count._all ?? 0) >= MAX_FILES_PER_ELEMENT) throw new UnprocessableEntityException(`An element can have at most ${MAX_FILES_PER_ELEMENT} files`);
        const row = await tx.supplierPpapFile.create({ data: { id: uuidv7(), companyCode: who.companyCode, ppapId: id, elementNo: no, fileName: name, fileMime: mime, fileSize: file.size, fileSha256: hash, storageKey: key, note, uploadedBy: who.actorId, uploadedByName: who.name }, select: FILE });
        await this.platform.audit(this.portalActor(who), "ATTACH", "SupplierPpap", id, `E${no} ${name} sha256=${hash}`, tx);
        return row;
      });
    } catch (error) {
      if (isUniqueViolation(error)) return (await existing())!;
      throw error;
    }
  }

  // 초안에서 올린 파일을 지운다(잘못 올린 파일 때문에 반려된 초안이 막히지 않도록). 저장소 파일은 내용 주소라 남기고(다른 요소가 같은 내용을 쓸 수 있음) 정리는 O3 작업에서 한다.
  async removeFile(who: Who, id: string, fileId: string) {
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.supplierPpap.updateMany({ where: { id, companyCode: who.companyCode, supplierCode: who.supplierCode, status: "DRAFT" }, data: { updatedAt: new Date() } });
      if (locked.count !== 1) { await this.mine(who, id, tx); throw new ConflictException("PPAP submission is no longer a draft"); }
      const gone = await tx.supplierPpapFile.deleteMany({ where: { id: fileId, ppapId: id, companyCode: who.companyCode } });
      if (gone.count !== 1) throw new NotFoundException("File not found");
      await this.platform.audit(this.portalActor(who), "DELETE_FILE", "SupplierPpap", id, fileId, tx);
    });
    return this.getFor(who, id);
  }

  // 제출: DRAFT → SUBMITTED. 같은 갱신에서 상태를 바꾼 뒤 파일 수를 세므로 동시 업로드는 한쪽만 이긴다.
  async submit(who: Who, id: string, rawVersion: string | undefined) {
    const expected = parseVersion(rawVersion);
    await this.prisma.$transaction(async (tx) => {
      const row = await this.mine(who, id, tx);
      if (row.status !== "DRAFT") throw new ConflictException(`PPAP submission is ${row.status}`);
      const done = await tx.supplierPpap.updateMany({ where: { id, companyCode: who.companyCode, supplierCode: who.supplierCode, version: expected, status: "DRAFT" }, data: { status: "SUBMITTED", submittedAt: new Date(), submittedBy: who.actorId, version: { increment: 1 } } });
      if (done.count !== 1) throw new ConflictException("Version conflict");
      const counts = new Map((await tx.supplierPpapFile.groupBy({ by: ["elementNo"], where: { ppapId: id }, _count: { _all: true } })).map((g) => [g.elementNo, g._count._all]));
      const missing = missingForSubmit(row.elements as SubmissionElement[], counts);
      if (missing.length) throw new UnprocessableEntityException(`PPAP required elements missing files: ${missing.join(", ")}`);
      await this.platform.audit(this.portalActor(who), "SUBMIT", "SupplierPpap", id, `${row.partNo} ${row.partRevision}`, tx, { before: { status: "DRAFT" }, after: { status: "SUBMITTED" } });
    });
    return this.getFor(who, id);
  }

  // ── 사내 ──
  list(actor: ActorContext, q: PpapQueryDto) {
    return this.prisma.supplierPpap.findMany({ where: { companyCode: actor.companyCode, supplierCode: q.supplierCode, status: q.status }, select: { id: true, supplierCode: true, partNo: true, partRevision: true, level: true, status: true, submittedAt: true, decidedAt: true, version: true }, orderBy: { createdAt: "desc" }, take: 200 });
  }
  async get(actor: ActorContext, id: string, db: Tx | PrismaService = this.prisma) {
    const row = await db.supplierPpap.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("PPAP submission not found");
    const files = await db.supplierPpapFile.findMany({ where: { ppapId: id, companyCode: actor.companyCode }, select: { ...FILE, uploadedBy: true }, orderBy: { createdAt: "asc" } });
    return { ...row, files };
  }
  async download(actor: ActorContext, fileId: string) {
    const row = await this.prisma.supplierPpapFile.findFirst({ where: { id: fileId, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("File not found");
    const buffer = await this.storage.read(row.storageKey).catch(() => { throw new ConflictException("File is missing from storage"); });
    if (sha256(buffer) !== row.fileSha256) throw new ConflictException("File integrity check failed");
    await this.platform.audit(actor, "DOWNLOAD", "SupplierPpap", row.ppapId, `${row.fileName} sha256=${row.fileSha256}`);
    return { buffer, fileName: row.fileName, mime: row.fileMime, sha256: row.fileSha256 };
  }

  // 결정(qms:approver). SUBMITTED에서만. 반려는 DRAFT로 되돌려 협력사가 고쳐 다시 제출한다. 결과는 협력사 수신함에 알린다.
  async review(actor: ActorContext, id: string, rawVersion: string | undefined, dto: PpapReviewDto) {
    const expected = parseVersion(rawVersion);
    if (dto.result !== "APPROVED" && !dto.comment) throw new UnprocessableEntityException(`comment is required for ${dto.result}`);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.supplierPpap.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!row) throw new NotFoundException("PPAP submission not found");
      if (row.status !== "SUBMITTED") throw new ConflictException(`PPAP submission is ${row.status}; only a submitted one can be decided`);
      const reviews = row.reviews as Review[];
      const review: Review = { result: dto.result, comment: dto.comment ?? null, reviewedAt: new Date().toISOString(), reviewedBy: actor.actorId };
      const status = dto.result === "REJECTED" ? "DRAFT" : dto.result;
      const done = await tx.supplierPpap.updateMany({ where: { id, companyCode: actor.companyCode, version: expected, status: "SUBMITTED" }, data: { status, reviews: json([...reviews, review]), decidedAt: new Date(), decidedBy: actor.actorId, version: { increment: 1 } } });
      if (done.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, `PPAP_${dto.result}`, "SupplierPpap", id, dto.comment?.slice(0, 2000), tx, { before: { status: "SUBMITTED" }, after: { status } });
      await this.messages.enqueue(tx, [{ companyCode: actor.companyCode, supplierCode: row.supplierCode, kind: "PPAP_DECIDED", title: `PPAP ${row.partNo} ${row.partRevision} ${RESULT_LABEL[dto.result]}`, link: `/ppap/${id}`, dedupeKey: `ppap:${id}:${reviews.length}` }]);
      return this.get(actor, id, tx);
    });
  }
}
