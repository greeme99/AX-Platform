// 협력사 포털(DEC-QMS-WEB-049-3·4). 협력사 코드는 토큰 클레임에서만 받고, 마스터에 없거나 해지된 코드는 접근 불가.
// 다른 협력사 데이터는 요청 값으로 고를 수 없고 타사 SCAR는 404라 존재 여부도 드러나지 않는다. 응답은 허용 목록 필드만 내보낸다.
import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { ScarResponseDto } from "../complaint/complaint.dto";
import { ComplaintService } from "../complaint/complaint.service";
import { ScarEvidenceService, type PortalWho, type UploadedScarFile } from "../complaint/scar-evidence.service";
import { PrismaService } from "../prisma/prisma";
import { CertificateService } from "../supplier/certificate.service";

type Who = PortalWho;
type Stored = { containment: string; rootCause: string; correctiveAction: string; preventiveAction?: string; respondedAt: string; channel?: string };
type Review = { result: string; comment: string | null; reviewedAt: string };

@Injectable()
export class PortalService {
  constructor(private readonly prisma: PrismaService, private readonly certs: CertificateService, private readonly complaints: ComplaintService, private readonly evidence: ScarEvidenceService) {}

  private async own(who: Who) {
    const s = await this.prisma.supplier.findFirst({ where: { companyCode: who.companyCode, code: who.supplierCode }, select: { id: true, code: true, name: true, status: true, contactEmail: true } });
    if (!s) throw new NotFoundException("Supplier not found");
    if (s.status === "TERMINATED") throw new ForbiddenException("Supplier access is terminated");
    return s;
  }
  // 내부 메모(대기 요청 사유·이력)는 보여주지 않는다. 승인 상태와 연락처만.
  async profile(who: Who) { const { code, name, status, contactEmail } = await this.own(who); return { code, name, status, contactEmail }; }
  async certificates(who: Who) {
    const s = await this.own(who);
    const rows = await this.certs.listFor({ actorId: who.actorId, companyCode: who.companyCode, roles: [] }, s.id);
    // 허용 목록만 노출: 등록자·내부 ID·버전은 숨긴다.
    return rows.map(({ id, standard, certNo, issuer, issuedOn, expiresOn, state }) => ({ id, standard, certNo, issuer, issuedOn, expiresOn, state }));
  }

  // ── SCAR ──  응답자·검토자 ID, 사내 연결(NCR·불만) 등은 숨기고, 반려 사유(comment)는 재응답에 필요해 보여준다.
  private view(r: { id: string; scarNo: string; title: string; description: string; dueAt: Date; status: string; responses: unknown; reviews: unknown; version: number }) {
    return {
      id: r.id, scarNo: r.scarNo, title: r.title, description: r.description, dueAt: r.dueAt, status: r.status, version: r.version,
      overdue: r.status === "ISSUED" && r.dueAt.getTime() < Date.now(),
      responses: (r.responses as Stored[]).map(({ containment, rootCause, correctiveAction, preventiveAction, respondedAt, channel }) => ({ containment, rootCause, correctiveAction, preventiveAction, respondedAt, channel })),
      reviews: (r.reviews as Review[]).map(({ result, comment, reviewedAt }) => ({ result, comment, reviewedAt })),
    };
  }
  async scars(who: Who) {
    await this.own(who);
    const rows = await this.prisma.scar.findMany({ where: { companyCode: who.companyCode, supplierCode: who.supplierCode }, orderBy: { createdAt: "desc" }, take: 200 });
    return rows.map((r) => this.view(r));
  }
  async scar(who: Who, id: string) {
    await this.own(who);
    const row = await this.prisma.scar.findFirst({ where: { id, companyCode: who.companyCode, supplierCode: who.supplierCode } });
    if (!row) throw new NotFoundException("SCAR not found");
    return this.view(row);
  }
  async respond(who: Who, id: string, version: string | undefined, dto: ScarResponseDto) {
    await this.scar(who, id); // 소유 확인(타사 404)
    await this.complaints.respondScar({ actorId: who.actorId, companyCode: who.companyCode, roles: [], name: who.name }, id, version, dto, "PORTAL");
    return this.scar(who, id);
  }
  async attachments(who: Who, id: string) { await this.own(who); return this.evidence.listForSupplier(who, id); }
  async attach(who: Who, id: string, file: UploadedScarFile | undefined, note?: string) { await this.own(who); return this.evidence.attach(who, id, file, note); }
}
