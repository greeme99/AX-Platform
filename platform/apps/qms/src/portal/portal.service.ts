// 협력사 포털 기반(DEC-QMS-WEB-049-3). 협력사 코드는 토큰 클레임에서만 받고, 마스터에 없거나 해지된 코드는 접근 불가.
// 다른 협력사 데이터는 요청 값으로 고를 수 없으므로 존재 여부도 드러나지 않는다.
import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma";
import { CertificateService } from "../supplier/certificate.service";

type Who = { companyCode: string; supplierCode: string; actorId: string };

@Injectable()
export class PortalService {
  constructor(private readonly prisma: PrismaService, private readonly certs: CertificateService) {}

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
}
