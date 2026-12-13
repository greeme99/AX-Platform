// 협력사 공지(DEC-QMS-WEB-049-5). 사내(qms:engineer)가 올리고 철회하며, 협력사는 포털에서 자기 대상 공지만 읽는다.
// 상태(ACTIVE·EXPIRED·WITHDRAWN)는 저장하지 않고 시각으로 계산한다. ponytail: 수정 없음(철회 후 재게시), 읽음 확인은 6단계 알림에서.
import { Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import { SupplierMessageService } from "./message.service";
import type { CreateNoticeDto } from "./supplier.dto";
import { noticeState } from "./supplier.policy";


@Injectable()
export class NoticeService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly messages: SupplierMessageService) {}

  async create(actor: ActorContext, dto: CreateNoticeDto) {
    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (expiresAt && expiresAt.getTime() <= Date.now()) throw new UnprocessableEntityException("expiresAt must be in the future");
    if (dto.supplierCode && !(await this.prisma.supplier.findFirst({ where: { companyCode: actor.companyCode, code: dto.supplierCode }, select: { id: true } }))) throw new NotFoundException("Supplier not found");
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.supplierNotice.create({ data: { id: uuidv7(), companyCode: actor.companyCode, supplierCode: dto.supplierCode ?? null, title: dto.title, body: dto.body, expiresAt, createdBy: actor.actorId, createdByName: actor.name } });
      await this.platform.audit(actor, "CREATE", "SupplierNotice", row.id, `${dto.supplierCode ?? "ALL"} ${dto.title}`, tx);
      // 대상 협력사 수신함에 알림(전체 대상은 해지 제외 전 협력사, 최대 5000).
      const targets = dto.supplierCode ? [{ code: dto.supplierCode }] : await tx.supplier.findMany({ where: { companyCode: actor.companyCode, status: { not: "TERMINATED" } }, select: { code: true }, take: 5000 });
      await this.messages.enqueue(tx, targets.map((t) => ({ companyCode: actor.companyCode, supplierCode: t.code, kind: "NOTICE" as const, title: `공지: ${dto.title}`, link: "/notices", dedupeKey: `notice:${row.id}` })));
      return { ...row, state: noticeState(row) };
    });
  }
  async list(actor: ActorContext) {
    const rows = await this.prisma.supplierNotice.findMany({ where: { companyCode: actor.companyCode }, orderBy: { createdAt: "desc" }, take: 200 });
    return rows.map((r) => ({ ...r, state: noticeState(r) }));
  }
  // 이미 철회된 공지는 그대로 돌려준다(재시도 안전). 철회 시각은 처음 값을 유지한다.
  withdraw(actor: ActorContext, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.supplierNotice.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!row) throw new NotFoundException("Notice not found");
      if (row.withdrawnAt) return { ...row, state: noticeState(row) };
      const done = await tx.supplierNotice.update({ where: { id }, data: { withdrawnAt: new Date() } });
      await this.platform.audit(actor, "WITHDRAW", "SupplierNotice", id, row.title, tx);
      return { ...done, state: noticeState(done) };
    });
  }
  // 포털: 전체 대상 + 본인 대상, 철회·만료 제외. 작성자는 숨긴다.
  async forSupplier(companyCode: string, supplierCode: string) {
    const now = new Date();
    const rows = await this.prisma.supplierNotice.findMany({
      where: { companyCode, withdrawnAt: null, AND: [{ OR: [{ supplierCode: null }, { supplierCode }] }, { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }] },
      orderBy: { createdAt: "desc" }, take: 100,
    });
    return rows.map(({ id, title, body, createdAt, expiresAt }) => ({ id, title, body, createdAt, expiresAt }));
  }
}
