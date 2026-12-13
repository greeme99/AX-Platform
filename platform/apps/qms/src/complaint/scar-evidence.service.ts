// SCAR 증빙 첨부(DEC-QMS-WEB-049-4). 협력사(포털)가 자기 SCAR에 올리고, 내려받기는 사내 역할만 한다.
// 같은 내용 재업로드는 기존 첨부를 돌려주고(멱등), SCAR당 개수 상한이 있으며, 응답 대기·종결 SCAR에는 올릴 수 없다(검토 중 증빙 변경 방지).
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService } from "../common/platform";
import { assertFileSignature, validateUpload } from "../document/document.policy";
import { DocumentStorage, sha256 } from "../document/document.storage";
import { assertPortalExtension, MAX_ATTACHMENTS_PER_SCAR, PORTAL_MAX_BYTES, scarAttachmentKey } from "../portal/portal.policy";
import { PrismaService } from "../prisma/prisma";

export type UploadedScarFile = { originalname: string; size: number; buffer: Buffer };
export type PortalWho = { companyCode: string; supplierCode: string; actorId: string; name?: string };
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const FIELDS = { id: true, scarId: true, fileName: true, fileMime: true, fileSize: true, fileSha256: true, note: true, uploadedBy: true, uploadedByName: true, createdAt: true } as const;
const SUPPLIER_FIELDS = { id: true, fileName: true, fileMime: true, fileSize: true, fileSha256: true, note: true, createdAt: true } as const;

@Injectable()
export class ScarEvidenceService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly storage: DocumentStorage) {}

  // ── 사내 ──
  async listInternal(actor: ActorContext, scarId: string) {
    if (!(await this.prisma.scar.count({ where: { id: scarId, companyCode: actor.companyCode } }))) throw new NotFoundException("SCAR not found");
    return this.prisma.scarAttachment.findMany({ where: { scarId, companyCode: actor.companyCode }, select: FIELDS, orderBy: { createdAt: "asc" } });
  }
  async download(actor: ActorContext, attachmentId: string) {
    const row = await this.prisma.scarAttachment.findFirst({ where: { id: attachmentId, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("Attachment not found");
    const buffer = await this.storage.read(row.storageKey).catch(() => { throw new ConflictException("Attachment file is missing from storage"); });
    if (sha256(buffer) !== row.fileSha256) throw new ConflictException("Attachment integrity check failed");
    await this.platform.audit(actor, "DOWNLOAD", "Scar", row.scarId, `${row.fileName} sha256=${row.fileSha256}`);
    return { buffer, fileName: row.fileName, mime: row.fileMime, sha256: row.fileSha256 };
  }

  // ── 협력사 포털 ──
  private async ownScar(who: PortalWho, scarId: string) {
    const scar = await this.prisma.scar.findFirst({ where: { id: scarId, companyCode: who.companyCode, supplierCode: who.supplierCode }, select: { id: true, status: true, scarNo: true } });
    if (!scar) throw new NotFoundException("SCAR not found");
    return scar;
  }
  async listForSupplier(who: PortalWho, scarId: string) {
    await this.ownScar(who, scarId);
    return this.prisma.scarAttachment.findMany({ where: { scarId, companyCode: who.companyCode }, select: SUPPLIER_FIELDS, orderBy: { createdAt: "asc" } });
  }

  async attach(who: PortalWho, scarId: string, file: UploadedScarFile | undefined, note?: string) {
    if (!file) throw new UnprocessableEntityException("Multipart field 'file' is required");
    const scar = await this.ownScar(who, scarId);
    if (scar.status !== "ISSUED") throw new ConflictException(`SCAR is ${scar.status}; evidence can be added only while a response is awaited`);
    const { name, mime, ext } = validateUpload(file.originalname, file.size, PORTAL_MAX_BYTES);
    assertPortalExtension(ext);
    assertFileSignature(ext, file.buffer);
    const hash = sha256(file.buffer);
    const key = scarAttachmentKey(who.companyCode, scarId, hash);
    const existing = () => this.prisma.scarAttachment.findFirst({ where: { scarId, companyCode: who.companyCode, fileSha256: hash }, select: SUPPLIER_FIELDS });
    const same = await existing();
    if (same) return same;
    // ponytail: DB 반영 실패 시에도 내용 주소 파일은 남긴다(재시도가 재사용, 경합에서 남의 파일을 지우지 않음). 고아 파일 정리는 O3 백업·정리 작업에서 한다.
    await this.storage.write(key, file.buffer);
    const actor: ActorContext = { actorId: who.actorId, companyCode: who.companyCode, roles: [], name: who.name };
    try {
      return await this.prisma.$transaction(async (tx) => {
        // SCAR 행을 잠가 응답 전환·동시 업로드와 직렬화한다: ISSUED 재확인 + 개수 상한.
        const locked = await tx.scar.updateMany({ where: { id: scarId, companyCode: who.companyCode, status: "ISSUED" }, data: { updatedAt: new Date() } });
        if (locked.count !== 1) throw new ConflictException("SCAR is no longer awaiting a response");
        if ((await tx.scarAttachment.count({ where: { scarId, companyCode: who.companyCode } })) >= MAX_ATTACHMENTS_PER_SCAR) throw new UnprocessableEntityException(`A SCAR can have at most ${MAX_ATTACHMENTS_PER_SCAR} attachments`);
        const row = await tx.scarAttachment.create({ data: { id: uuidv7(), companyCode: who.companyCode, scarId, fileName: name, fileMime: mime, fileSize: file.size, fileSha256: hash, storageKey: key, note, uploadedBy: who.actorId, uploadedByName: who.name }, select: SUPPLIER_FIELDS });
        await this.platform.audit(actor, "ATTACH", "Scar", scarId, `${name} sha256=${hash}`, tx);
        return row;
      });
    } catch (error) {
      if (isUniqueViolation(error)) return (await existing())!;
      throw error;
    }
  }
}
