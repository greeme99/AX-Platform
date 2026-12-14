// 협력사 인증서 만료 관리(DEC-QMS-WEB-049-2). 만료 상태는 날짜로 계산하고, 갱신은 만료일만 늦출 수 있다(낙관적 잠금·감사).
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { CertificateQueryDto, CreateCertificateDto, RenewCertificateDto } from "./supplier.dto";
import { certState } from "./supplier.policy";

type Row = Prisma.SupplierCertificateGetPayload<object>;
const view = (r: Row, now = new Date()) => ({ ...r, state: certState(r.expiresOn, now) });
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const parseDay = (value: string) => {
  const d = new Date(value);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new UnprocessableEntityException("Invalid date");
  return d;
};

@Injectable()
export class CertificateService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  private async supplier(actor: ActorContext, id: string) {
    const s = await this.prisma.supplier.findFirst({ where: { id, companyCode: actor.companyCode }, select: { id: true, code: true } });
    if (!s) throw new NotFoundException("Supplier not found");
    return s;
  }
  async listFor(actor: ActorContext, supplierId: string) {
    await this.supplier(actor, supplierId);
    const rows = await this.prisma.supplierCertificate.findMany({ where: { companyCode: actor.companyCode, supplierId }, orderBy: { expiresOn: "asc" }, take: 200 });
    return rows.map((r) => view(r));
  }
  // 전체 점검: 협력사 코드·이름·상태를 붙여 만료일 순으로 본다.
  async listAll(actor: ActorContext, q: CertificateQueryDto) {
    const [rows, suppliers] = await Promise.all([
      this.prisma.supplierCertificate.findMany({ where: { companyCode: actor.companyCode }, orderBy: { expiresOn: "asc" }, take: 1000 }),
      this.prisma.supplier.findMany({ where: { companyCode: actor.companyCode }, select: { id: true, code: true, name: true, status: true } }),
    ]);
    const by = new Map(suppliers.map((s) => [s.id, s]));
    const now = new Date();
    return rows
      .map((r) => ({ ...view(r, now), supplierCode: by.get(r.supplierId)?.code ?? null, supplierName: by.get(r.supplierId)?.name ?? null, supplierStatus: by.get(r.supplierId)?.status ?? null }))
      .filter((r) => !q.state || r.state === q.state);
  }

  async create(actor: ActorContext, supplierId: string, dto: CreateCertificateDto) {
    const s = await this.supplier(actor, supplierId);
    const issuedOn = parseDay(dto.issuedOn), expiresOn = parseDay(dto.expiresOn);
    if (expiresOn <= issuedOn) throw new UnprocessableEntityException("expiresOn must be after issuedOn");
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.supplierCertificate.create({ data: { id: uuidv7(), companyCode: actor.companyCode, supplierId, standard: dto.standard, certNo: dto.certNo, issuer: dto.issuer, issuedOn, expiresOn, createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException("Certificate already registered") : error; });
      await this.platform.audit(actor, "CREATE", "SupplierCertificate", row.id, `${s.code} ${dto.standard} ${dto.certNo}`, tx, { after: { standard: dto.standard, expiresOn: dto.expiresOn } });
      return view(row);
    });
  }

  // 갱신: 만료일만 늦출 수 있다(같거나 당기면 422).
  renew(actor: ActorContext, id: string, rawVersion: string | undefined, dto: RenewCertificateDto) {
    const expected = parseVersion(rawVersion);
    const expiresOn = parseDay(dto.expiresOn);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.supplierCertificate.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!row) throw new NotFoundException("Certificate not found");
      if (row.version !== expected) throw new ConflictException("Version conflict");
      if (expiresOn <= row.expiresOn) throw new UnprocessableEntityException("expiresOn must be later than the current expiry");
      const result = await tx.supplierCertificate.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { expiresOn, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, "RENEW", "SupplierCertificate", id, undefined, tx, { before: { expiresOn: row.expiresOn.toISOString().slice(0, 10) }, after: { expiresOn: dto.expiresOn } });
      return view(await tx.supplierCertificate.findFirstOrThrow({ where: { id } }));
    });
  }

  // ASL 연동: 만료된 인증서 목록(승인 요청 차단에 쓴다).
  expiredFor(actor: ActorContext, supplierId: string) {
    const today = new Date(new Date().toISOString().slice(0, 10));
    return this.prisma.supplierCertificate.findMany({ where: { companyCode: actor.companyCode, supplierId, expiresOn: { lt: today } }, select: { standard: true, certNo: true } });
  }
}
