// 협력사 마스터·ASL 상태(DEC-QMS-WEB-049). 상태 변경은 요청 → 다른 승인자 결정, 이력은 추가만. 기존 문자열 supplierCode는 그대로 두고 미등록 코드는 점검 목록으로 보여준다.
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import { assertDifferentActor } from "../quality/quality.policy";
import type { CreateSupplierDto, StatusDecisionDto, StatusRequestDto, SupplierQueryDto, UpdateSupplierDto } from "./supplier.dto";
import { CertificateService } from "./certificate.service";
import { assertStatusChange } from "./supplier.policy";

type Tx = Prisma.TransactionClient;
type Row = Prisma.SupplierGetPayload<object>;
type Change = { data: Prisma.SupplierUpdateManyMutationInput; action: string; reason?: string; change?: { before?: unknown; after?: unknown } };
const json = (value: unknown) => value as Prisma.InputJsonValue;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

@Injectable()
export class SupplierService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly certs: CertificateService) {}

  private async get(actor: ActorContext, id: string, db: Tx | PrismaService = this.prisma) {
    const row = await db.supplier.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("Supplier not found");
    return row;
  }
  list(actor: ActorContext, q: SupplierQueryDto) {
    return this.prisma.supplier.findMany({
      where: { companyCode: actor.companyCode, status: q.status, ...(q.q ? { OR: [{ code: { contains: q.q, mode: "insensitive" as const } }, { name: { contains: q.q, mode: "insensitive" as const } }] } : {}) },
      orderBy: { code: "asc" }, take: 500,
    });
  }
  getOne(actor: ActorContext, id: string) { return this.get(actor, id); }

  create(actor: ActorContext, dto: CreateSupplierDto) {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.supplier.create({ data: { id: uuidv7(), companyCode: actor.companyCode, code: dto.code, name: dto.name, contactEmail: dto.contactEmail, createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`Supplier ${dto.code} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "Supplier", row.id, dto.code, tx, { after: { code: dto.code, name: dto.name, status: "CANDIDATE" } });
      return row;
    });
  }

  // 낙관적 잠금 + 감사로그. fn은 갱신 값과 감사 정보를 돌려준다.
  private mutate(actor: ActorContext, id: string, rawVersion: string | undefined, fn: (row: Row) => Change) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.get(actor, id, tx);
      if (row.version !== expected) throw new ConflictException("Version conflict");
      const { data, action, reason, change } = fn(row);
      const result = await tx.supplier.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, action, "Supplier", id, reason, tx, change);
      return this.get(actor, id, tx);
    });
  }

  update(actor: ActorContext, id: string, v: string | undefined, dto: UpdateSupplierDto) {
    if (dto.name === undefined && dto.contactEmail === undefined) throw new UnprocessableEntityException("name or contactEmail is required");
    return this.mutate(actor, id, v, (row) => ({ data: { name: dto.name, contactEmail: dto.contactEmail }, action: "UPDATE", change: { before: { name: row.name, contactEmail: row.contactEmail }, after: { name: dto.name ?? row.name, contactEmail: dto.contactEmail ?? row.contactEmail } } }));
  }

  // 상태 변경 요청: 진행 중인 요청은 하나만.
  async requestStatus(actor: ActorContext, id: string, v: string | undefined, dto: StatusRequestDto) {
    // ASL 연동(DEC-049-2): 만료된 인증서가 있으면 승인(APPROVED) 요청 불가.
    if (dto.status === "APPROVED") {
      const expired = await this.certs.expiredFor(actor, id);
      if (expired.length) throw new UnprocessableEntityException(`Expired certificate: ${expired.map((e) => `${e.standard} ${e.certNo}`).join(", ")}`);
    }
    return this.mutate(actor, id, v, (row) => {
      if (row.pendingStatus) throw new ConflictException("A status change request is already pending");
      const problem = assertStatusChange(row.status, dto.status);
      if (problem) throw new UnprocessableEntityException(problem);
      return { data: { pendingStatus: dto.status, pendingReason: dto.reason, pendingBy: actor.actorId, pendingAt: new Date() }, action: "REQUEST_STATUS", reason: dto.reason, change: { before: { status: row.status }, after: { pendingStatus: dto.status } } };
    });
  }

  // 요청자와 다른 승인자. 반려는 사유 필수. 승인하면 상태가 바뀌고 이력이 추가된다.
  decideStatus(actor: ActorContext, id: string, v: string | undefined, dto: StatusDecisionDto) {
    return this.mutate(actor, id, v, (row) => {
      if (!row.pendingStatus) throw new ConflictException("No pending status change request");
      assertDifferentActor(actor.actorId, row.pendingBy, "decision");
      if (dto.decision === "REJECTED" && !dto.note) throw new UnprocessableEntityException("note is required to reject a request");
      const approved = dto.decision === "APPROVED";
      const history = [...(row.history as unknown as object[]), { from: row.status, to: row.pendingStatus, outcome: dto.decision, reason: row.pendingReason, note: dto.note ?? null, requestedBy: row.pendingBy, decidedBy: actor.actorId, decidedAt: new Date().toISOString() }];
      return {
        data: { status: approved ? row.pendingStatus : row.status, pendingStatus: null, pendingReason: null, pendingBy: null, pendingAt: null, history: json(history) },
        action: approved ? "APPROVE_STATUS" : "REJECT_STATUS", reason: dto.note ?? row.pendingReason ?? undefined, change: { before: { status: row.status }, after: { status: approved ? row.pendingStatus : row.status } },
      };
    });
  }

  // 마스터에 없는 협력사 코드(SCAR·수입검사 Lot·COPQ·변경)를 보여줘 등록을 유도한다.
  async unregisteredCodes(actor: ActorContext) {
    const c = actor.companyCode;
    const [scars, lots, copq, changes, master] = await Promise.all([
      this.prisma.scar.findMany({ where: { companyCode: c }, distinct: ["supplierCode"], select: { supplierCode: true }, take: 1000 }),
      this.prisma.inspectionLot.findMany({ where: { companyCode: c, supplierCode: { not: null } }, distinct: ["supplierCode"], select: { supplierCode: true }, take: 1000 }),
      this.prisma.copqEntry.findMany({ where: { companyCode: c, supplierCode: { not: null } }, distinct: ["supplierCode"], select: { supplierCode: true }, take: 1000 }),
      this.prisma.changeRequest.findMany({ where: { companyCode: c, supplierCode: { not: null } }, distinct: ["supplierCode"], select: { supplierCode: true }, take: 1000 }),
      this.prisma.supplier.findMany({ where: { companyCode: c }, select: { code: true } }),
    ]);
    const known = new Set(master.map((m) => m.code.toLowerCase()));
    const used = new Set([...scars, ...lots, ...copq, ...changes].map((r) => r.supplierCode).filter((x): x is string => !!x));
    return { codes: [...used].filter((x) => !known.has(x.toLowerCase())).sort() };
  }
}
