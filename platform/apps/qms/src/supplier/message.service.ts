// 협력사 알림(DEC-QMS-WEB-049-6). 포털 수신함 + 메일. 한 행이 수신함 항목이자 메일 대기열이다.
// 메일은 협력사별로 묶어 "새 알림 N건 + 포털 링크"만 보낸다(내용 미포함). 수신함은 협력사 본인 것만 읽는다.
// dedupeKey로 같은 사건의 중복 알림을 막는다(인증서 만료 스캔을 몇 번 돌려도 상태가 바뀔 때만 새 알림).
import { Injectable, NotFoundException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import type { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { PrismaService } from "../prisma/prisma";
import { certState } from "./supplier.policy";

export const MESSAGE_KINDS = ["SCAR_ISSUED", "SCAR_REJECTED", "SCAR_CLOSED", "NOTICE", "CERT_EXPIRING", "CERT_EXPIRED", "PPAP_DECIDED"] as const;
export type NewMessage = { companyCode: string; supplierCode: string; kind: (typeof MESSAGE_KINDS)[number]; title: string; link: string; dedupeKey: string };
type Db = Prisma.TransactionClient | PrismaService;
const INBOX = { id: true, kind: true, title: true, link: true, createdAt: true, readAt: true } as const;
type Who = { companyCode: string; supplierCode: string };

@Injectable()
export class SupplierMessageService {
  constructor(private readonly prisma: PrismaService) {}

  // 호출한 쪽의 트랜잭션 안에서 쓴다. 같은 dedupeKey는 무시한다.
  async enqueue(db: Db, rows: NewMessage[]) {
    if (!rows.length) return;
    await db.supplierMessage.createMany({ data: rows.map((r) => ({ id: uuidv7(), ...r, title: r.title.slice(0, 300) })), skipDuplicates: true });
  }

  // ── 포털 ──
  async inbox(who: Who) {
    const [items, unread] = await Promise.all([
      this.prisma.supplierMessage.findMany({ where: { companyCode: who.companyCode, supplierCode: who.supplierCode }, select: INBOX, orderBy: { createdAt: "desc" }, take: 100 }),
      this.prisma.supplierMessage.count({ where: { companyCode: who.companyCode, supplierCode: who.supplierCode, readAt: null } }),
    ]);
    return { unread, items };
  }
  // 이미 읽은 항목은 처음 읽은 시각을 유지한다(재시도 안전). 타사·없는 ID는 404.
  async markRead(who: Who, id: string) {
    const row = await this.prisma.supplierMessage.findFirst({ where: { id, companyCode: who.companyCode, supplierCode: who.supplierCode }, select: INBOX });
    if (!row) throw new NotFoundException("Message not found");
    if (row.readAt) return row;
    await this.prisma.supplierMessage.updateMany({ where: { id, readAt: null }, data: { readAt: new Date() } });
    return this.prisma.supplierMessage.findFirstOrThrow({ where: { id }, select: INBOX });
  }
  async markAllRead(who: Who) {
    const done = await this.prisma.supplierMessage.updateMany({ where: { companyCode: who.companyCode, supplierCode: who.supplierCode, readAt: null }, data: { readAt: new Date() } });
    return { updated: done.count };
  }

  // ── 사내 ──
  listFor(actor: ActorContext, supplierCode?: string) {
    return this.prisma.supplierMessage.findMany({
      where: { companyCode: actor.companyCode, ...(supplierCode ? { supplierCode } : {}) },
      select: { ...INBOX, supplierCode: true, emailStatus: true, emailAttempts: true, emailSentAt: true, emailLastError: true }, orderBy: { createdAt: "desc" }, take: 200,
    });
  }

  // 인증서 만료 알림. 만료 후 30일이 지난 건은 더 알리지 않는다(오래된 만료분이 스캔 한도를 채우는 것을 막는다). 상태(임박·만료)가 바뀌거나 만료일이 갱신되면 새 알림이 생긴다. 해지 협력사는 제외.
  async scanCertificates(now = new Date()) {
    const horizon = new Date(now.getTime() + 90 * 86_400_000);
    const certs = await this.prisma.supplierCertificate.findMany({ where: { expiresOn: { gte: new Date(now.getTime() - 30 * 86_400_000), lte: horizon } }, orderBy: { expiresOn: "asc" }, take: 2000 });
    if (!certs.length) return 0;
    const suppliers = await this.prisma.supplier.findMany({ where: { id: { in: [...new Set(certs.map((c) => c.supplierId))] }, status: { not: "TERMINATED" } }, select: { id: true, code: true, companyCode: true } });
    const by = new Map(suppliers.map((s) => [s.id, s]));
    const rows = certs.flatMap((c): NewMessage[] => {
      const s = by.get(c.supplierId); const state = certState(c.expiresOn, now);
      if (!s || state === "VALID") return [];
      const day = c.expiresOn.toISOString().slice(0, 10);
      return [{ companyCode: s.companyCode, supplierCode: s.code, kind: state === "EXPIRED" ? "CERT_EXPIRED" : "CERT_EXPIRING", title: `${c.standard} 인증서 ${state === "EXPIRED" ? "만료" : "만료 임박"} (${day})`, link: "/certificates", dedupeKey: `cert:${c.id}:${state}:${day}` }];
    });
    await this.enqueue(this.prisma, rows);
    return rows.length;
  }
}
