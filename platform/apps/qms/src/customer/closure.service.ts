// 고객 종결 확인·재오픈(DEC-QMS-WEB-050-5). 사내가 D8로 종결한 불만을 고객이 한 번 확인(승인/거부+만족도)한다.
// 거부 또는 만족도 2 이하면 근본 원인(D4)부터 재조사로 되돌리고(D4~D8 완료 기록 삭제), 재오픈 횟수·이력을 남기고 사내 알림 이벤트를 낸다.
// ponytail: 묶인 자식 불만은 종결 그대로 두고, 고객 공개 요약은 그대로 둔다(재공개·갱신은 후속). SLA 시계는 접수 기준 그대로.
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService } from "../common/platform";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import { PrismaService } from "../prisma/prisma";
import type { ConfirmClosureDto } from "./customer.dto";
import type { CustomerWho } from "./customer-portal.service";
import { decideConfirmation, REOPEN_FROM_STAGE } from "./customer.policy";

@Injectable()
export class ClosureService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  async confirm(who: CustomerWho, complaintId: string, dto: ConfirmClosureDto) {
    const { reopen } = decideConfirmation(dto.decision, dto.satisfaction, dto.comment);
    const actor: ActorContext = { actorId: who.actorId, companyCode: who.companyCode, roles: [], name: who.name };
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.complaint.findFirst({ where: { id: complaintId, companyCode: who.companyCode, customerCode: who.customerCode, parentComplaintId: null, OR: [{ channel: "PORTAL" }, { disclosedAt: { not: null } }] }, select: { complaintNo: true, status: true, stages: true, confirmations: true, confirmedAt: true, reopenCount: true } });
      if (!row) throw new NotFoundException("Complaint not found");
      if (row.status !== "CLOSED") throw new ConflictException("Complaint is not closed yet");
      if (row.confirmedAt) throw new ConflictException("Closure is already confirmed");
      const now = new Date();
      const entry = { decision: dto.decision, satisfaction: dto.satisfaction, comment: dto.comment ?? null, at: now.toISOString(), by: who.actorId, reopened: reopen };
      const stages = { ...(row.stages as Record<string, unknown>) };
      if (reopen) for (const s of REOPEN_FROM_STAGE) delete stages[s];
      const history = [...(row.confirmations as unknown[]), entry] as Prisma.InputJsonValue;
      const data: Prisma.ComplaintUpdateManyMutationInput = reopen
        ? { status: "IN_PROGRESS", stages: stages as Prisma.InputJsonValue, closedAt: null, closedBy: null, reopenCount: { increment: 1 }, confirmations: history, version: { increment: 1 } }
        : { confirmedAt: now, confirmations: history, version: { increment: 1 } };
      // 한 번만 성공: 종결 상태이고 아직 확인 전인 행만 갱신한다(동시 요청은 하나만).
      const done = await tx.complaint.updateMany({ where: { id: complaintId, companyCode: who.companyCode, customerCode: who.customerCode, status: "CLOSED", confirmedAt: null }, data });
      if (done.count !== 1) throw new ConflictException("Closure is already confirmed");
      await this.platform.audit(actor, reopen ? "REOPEN" : "CONFIRM_CLOSURE", "Complaint", complaintId, `${dto.decision} satisfaction=${dto.satisfaction}`, tx, { before: { status: "CLOSED" }, after: { status: reopen ? "IN_PROGRESS" : "CLOSED", satisfaction: dto.satisfaction, comment: dto.comment ?? null } });
      if (reopen) await this.platform.event("com.ax.qms.complaint.reopened.v1", { complaintId, complaintNo: row.complaintNo, companyCode: who.companyCode, reopenCount: row.reopenCount + 1 }, tx);
      return { reopened: reopen, status: reopen ? "IN_PROGRESS" : "CLOSED", confirmedAt: reopen ? null : now, reopenCount: row.reopenCount + (reopen ? 1 : 0) };
    });
  }
}
