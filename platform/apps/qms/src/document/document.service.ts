// 통제문서의 개정·검토·승인·발효·폐지를 전자서명·감사로그와 같은 트랜잭션으로 기록하고 원본 파일 무결성을 검증한다.
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { loadAppConfig } from "../config/app-config";
import { PrismaService } from "../prisma/prisma";
import type { CreateDocumentDto, CreateDocumentVersionDto } from "./document.dto";
import { assertDistinctSigners, assertDocTransition, assertFileSignature, assertUploaderSubmits, isDocumentStaff, OPEN_STATUSES, storageKey, validateUpload, visibleVersions } from "./document.policy";
import { DocumentStorage, sha256 } from "./document.storage";
import { emitRetraining } from "../training/training.service";

type Tx = Prisma.TransactionClient;
type Meaning = "AUTHORED" | "REVIEWED" | "CHANGES_REQUESTED" | "APPROVED" | "RELEASED" | "OBSOLETED";
export type UploadedFile = { originalname: string; size: number; buffer: Buffer };

const versionInclude = { signatures: { orderBy: { signedAt: "asc" as const } } };
const PUBLIC_VERSION_FIELDS = ["id", "documentId", "revision", "changeSummary", "status", "fileName", "fileMime", "fileSize", "fileSha256", "uploadedBy", "authoredBy", "reviewedBy", "approvedBy", "releasedBy", "effectiveAt", "supersededAt", "obsoletedAt", "version", "createdAt", "updatedAt", "signatures"] as const;

@Injectable()
export class DocumentService {
  private readonly maxBytes = loadAppConfig().documentMaxBytes;
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly storage: DocumentStorage) {}

  // 저장 경로(storageKey)는 응답에 내보내지 않는다.
  private view<T extends Record<string, unknown>>(version: T) {
    return Object.fromEntries(PUBLIC_VERSION_FIELDS.filter((key) => key in version).map((key) => [key, version[key]]));
  }

  // 현장 역할에게는 내부 식별자(sub)와 검토 의견을 내보내지 않고 서명 사실만 보여준다.
  private shopFloorView(version: Prisma.DocumentVersionGetPayload<{ include: typeof versionInclude }>) {
    return {
      ...this.view(version), uploadedBy: null, authoredBy: null, reviewedBy: null, approvedBy: null, releasedBy: null,
      signatures: version.signatures.map(({ id, meaning, signerName, role, signedAt, contentSha256 }) => ({ id, meaning, signerName, role, signedAt, contentSha256 })),
    };
  }

  // 문서 단위 개정 생성·발효를 직렬화해 진행 중 개정·발효본이 둘 생기지 않게 한다.
  private async lockDocument(tx: Tx, documentId: string) {
    await tx.$queryRaw`SELECT id FROM qms.controlled_documents WHERE id = ${documentId}::uuid FOR UPDATE`;
  }

  private documentView(document: Prisma.ControlledDocumentGetPayload<{ include: { versions: { include: typeof versionInclude } } }>, staff: boolean) {
    const versions = visibleVersions(document.versions, staff);
    return {
      id: document.id, companyCode: document.companyCode, docNo: document.docNo, title: document.title, category: document.category, createdBy: document.createdBy, createdAt: document.createdAt,
      effectiveRevision: document.versions.find((version) => version.status === "EFFECTIVE")?.revision ?? null,
      versions: versions.map((version) => (staff ? this.view(version) : this.shopFloorView(version))),
    };
  }

  private async versionOf(actor: ActorContext, id: string, tx: Tx | PrismaService = this.prisma) {
    const version = await tx.documentVersion.findFirst({ where: { id, companyCode: actor.companyCode }, include: versionInclude });
    if (!version) throw new NotFoundException("Document version not found");
    return version;
  }

  // If-Match-Version(과 필요 시 상태)이 일치할 때만 갱신한다(경합 시 409).
  private async update(tx: Tx, id: string, expectedVersion: number, data: Prisma.DocumentVersionUpdateManyMutationInput, status?: "DRAFT") {
    const result = await tx.documentVersion.updateMany({ where: { id, version: expectedVersion, ...(status ? { status } : {}) }, data: { ...data, version: { increment: 1 } } });
    if (result.count !== 1) throw new ConflictException("Version conflict");
  }

  private sign(tx: Tx, actor: ActorContext, versionId: string, role: string, meaning: Meaning, contentSha256: string, comment: string) {
    return tx.documentSignature.create({ data: { id: uuidv7(), versionId, signerId: actor.actorId, signerName: actor.name ?? actor.actorId, role, meaning, contentSha256, comment } });
  }

  private async verifyFile(version: { storageKey: string | null; fileSha256: string | null }) {
    if (!version.storageKey || !version.fileSha256) throw new UnprocessableEntityException("Document file is required");
    const buffer = await this.storage.read(version.storageKey).catch(() => { throw new ConflictException("Document file is missing from storage"); });
    if (sha256(buffer) !== version.fileSha256) throw new ConflictException("Document integrity check failed");
    return buffer;
  }

  async list(actor: ActorContext, category?: string, q?: string) {
    const staff = isDocumentStaff(actor.roles);
    const documents = await this.prisma.controlledDocument.findMany({
      where: { companyCode: actor.companyCode, category, ...(q ? { OR: [{ docNo: { contains: q, mode: "insensitive" } }, { title: { contains: q, mode: "insensitive" } }] } : {}), ...(staff ? {} : { versions: { some: { status: "EFFECTIVE" } } }) },
      include: { versions: { include: versionInclude, orderBy: { createdAt: "asc" } } }, orderBy: { docNo: "asc" },
    });
    return documents.map((document) => this.documentView(document, staff));
  }

  async get(actor: ActorContext, id: string) {
    const staff = isDocumentStaff(actor.roles);
    const document = await this.prisma.controlledDocument.findFirst({ where: { id, companyCode: actor.companyCode }, include: { versions: { include: versionInclude, orderBy: { createdAt: "asc" } } } });
    if (!document || (!staff && !document.versions.some((version) => version.status === "EFFECTIVE"))) throw new NotFoundException("Document not found");
    return this.documentView(document, staff);
  }

  async create(actor: ActorContext, dto: CreateDocumentDto) {
    return this.prisma.$transaction(async (tx) => {
      if (await tx.controlledDocument.findUnique({ where: { companyCode_docNo: { companyCode: actor.companyCode, docNo: dto.docNo } } })) throw new ConflictException(`Document ${dto.docNo} already exists`);
      const document = await tx.controlledDocument.create({ data: { id: uuidv7(), companyCode: actor.companyCode, docNo: dto.docNo, title: dto.title, category: dto.category, createdBy: actor.actorId } });
      const version = await tx.documentVersion.create({ data: { id: uuidv7(), documentId: document.id, companyCode: actor.companyCode, revision: dto.revision, changeSummary: dto.changeSummary, authoredBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "ControlledDocument", document.id, `${dto.docNo} ${dto.title}`, tx);
      await this.platform.audit(actor, "CREATE", "DocumentVersion", version.id, `Rev.${dto.revision}`, tx);
      const full = await tx.controlledDocument.findUniqueOrThrow({ where: { id: document.id }, include: { versions: { include: versionInclude } } });
      return this.documentView(full, true);
    });
  }

  async createVersion(actor: ActorContext, documentId: string, dto: CreateDocumentVersionDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockDocument(tx, documentId);
      const document = await tx.controlledDocument.findFirst({ where: { id: documentId, companyCode: actor.companyCode }, include: { versions: true } });
      if (!document) throw new NotFoundException("Document not found");
      const open = document.versions.find((version) => OPEN_STATUSES.includes(version.status));
      if (open) throw new ConflictException(`Revision ${open.revision} is still ${open.status}`);
      if (document.versions.some((version) => version.revision === dto.revision)) throw new ConflictException(`Revision ${dto.revision} already exists`);
      const version = await tx.documentVersion.create({ data: { id: uuidv7(), documentId, companyCode: actor.companyCode, revision: dto.revision, changeSummary: dto.changeSummary, authoredBy: actor.actorId }, include: versionInclude });
      await this.platform.audit(actor, "CREATE", "DocumentVersion", version.id, `Rev.${dto.revision}`, tx);
      return this.view(version);
    });
  }

  async upload(actor: ActorContext, id: string, rawVersion: string | undefined, file: UploadedFile | undefined) {
    const expected = parseVersion(rawVersion);
    if (!file) throw new UnprocessableEntityException("Multipart field 'file' is required");
    const current = await this.versionOf(actor, id);
    assertDocTransition(current.status, "DRAFT");
    const { name, mime, ext } = validateUpload(file.originalname, file.size, this.maxBytes);
    assertFileSignature(ext, file.buffer);
    const hash = sha256(file.buffer);
    const key = storageKey(actor.companyCode, current.documentId, current.id, hash);
    // 새 파일을 별도 키로 먼저 쓰고, DB 반영(버전·DRAFT 조건)이 실패하면 새 파일만 지운다. 이전 파일은 보존된다.
    const wrote = await this.storage.write(key, file.buffer);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.update(tx, id, expected, { fileName: name, fileMime: mime, fileSize: file.size, fileSha256: hash, storageKey: key, uploadedBy: actor.actorId }, "DRAFT");
        await this.platform.audit(actor, "UPLOAD", "DocumentVersion", id, `${name} sha256=${hash}`, tx);
        return this.view(await this.versionOf(actor, id, tx));
      });
    } catch (error) {
      if (wrote) await this.storage.remove(key);
      throw error;
    }
  }

  async submit(actor: ActorContext, id: string, rawVersion: string | undefined, comment: string) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const current = await this.versionOf(actor, id, tx);
      assertDocTransition(current.status, "DRAFT");
      assertUploaderSubmits(actor.actorId, current.uploadedBy);
      await this.verifyFile(current);
      // 본문을 올린 제출자가 작성 책임을 서명하므로 작성자로 기록한다.
      await this.update(tx, id, expected, { status: "IN_REVIEW", authoredBy: actor.actorId, reviewedBy: null });
      await this.sign(tx, actor, id, "qms:engineer", "AUTHORED", current.fileSha256!, comment);
      await this.platform.audit(actor, "SUBMIT", "DocumentVersion", id, comment, tx);
      return this.view(await this.versionOf(actor, id, tx));
    });
  }

  async review(actor: ActorContext, id: string, rawVersion: string | undefined, approved: boolean, comment: string) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const current = await this.versionOf(actor, id, tx);
      assertDocTransition(current.status, "IN_REVIEW");
      if (current.reviewedBy) throw new ConflictException("Document version is already reviewed");
      assertDistinctSigners("review", actor.actorId, current);
      await this.update(tx, id, expected, approved ? { reviewedBy: actor.actorId } : { status: "DRAFT", reviewedBy: null });
      await this.sign(tx, actor, id, "qms:reviewer", approved ? "REVIEWED" : "CHANGES_REQUESTED", current.fileSha256!, comment);
      await this.platform.audit(actor, approved ? "REVIEW" : "REJECT", "DocumentVersion", id, comment, tx);
      return this.view(await this.versionOf(actor, id, tx));
    });
  }

  async approve(actor: ActorContext, id: string, rawVersion: string | undefined, comment: string) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const current = await this.versionOf(actor, id, tx);
      assertDocTransition(current.status, "IN_REVIEW");
      if (!current.reviewedBy) throw new UnprocessableEntityException("Document version must be reviewed before approval");
      assertDistinctSigners("approve", actor.actorId, current);
      await this.update(tx, id, expected, { status: "APPROVED", approvedBy: actor.actorId });
      await this.sign(tx, actor, id, "qms:approver", "APPROVED", current.fileSha256!, comment);
      await this.platform.audit(actor, "APPROVE", "DocumentVersion", id, comment, tx);
      return this.view(await this.versionOf(actor, id, tx));
    });
  }

  async release(actor: ActorContext, id: string, rawVersion: string | undefined, comment: string) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const current = await this.versionOf(actor, id, tx);
      assertDocTransition(current.status, "APPROVED");
      assertDistinctSigners("release", actor.actorId, current);
      await this.verifyFile(current);
      await this.lockDocument(tx, current.documentId);
      const now = new Date();
      const previous = await tx.documentVersion.findMany({ where: { documentId: current.documentId, status: "EFFECTIVE" } });
      for (const old of previous) {
        await this.update(tx, old.id, old.version, { status: "SUPERSEDED", supersededAt: now });
        await this.platform.audit(actor, "SUPERSEDE", "DocumentVersion", old.id, `Superseded by Rev.${current.revision}`, tx);
      }
      await this.update(tx, id, expected, { status: "EFFECTIVE", effectiveAt: now, releasedBy: actor.actorId });
      await this.sign(tx, actor, id, "qms:approver", "RELEASED", current.fileSha256!, comment);
      await this.platform.audit(actor, "RELEASE", "DocumentVersion", id, comment, tx);
      await emitRetraining(this.platform, actor, tx, current.documentId, current.revision); // 활성 연결 교육 과정이 없으면 no-op
      return this.view(await this.versionOf(actor, id, tx));
    });
  }

  async obsolete(actor: ActorContext, id: string, rawVersion: string | undefined, reason: string) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const current = await this.versionOf(actor, id, tx);
      assertDocTransition(current.status, "EFFECTIVE");
      await this.update(tx, id, expected, { status: "OBSOLETE", obsoletedAt: new Date() });
      await this.sign(tx, actor, id, "qms:approver", "OBSOLETED", current.fileSha256!, reason);
      await this.platform.audit(actor, "OBSOLETE", "DocumentVersion", id, reason, tx);
      return this.view(await this.versionOf(actor, id, tx));
    });
  }

  async download(actor: ActorContext, id: string) {
    const version = await this.prisma.documentVersion.findFirst({ where: { id, companyCode: actor.companyCode } });
    // 현장 사용자에게는 발효본만 노출하고 그 외는 존재 여부도 숨긴다.
    if (!version || (!isDocumentStaff(actor.roles) && version.status !== "EFFECTIVE") || !version.storageKey) throw new NotFoundException("Document file not found");
    const buffer = await this.verifyFile(version);
    return { buffer, fileName: version.fileName ?? `${version.revision}.bin`, mime: version.fileMime ?? "application/octet-stream", sha256: version.fileSha256! };
  }
}
