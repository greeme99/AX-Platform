// 교육 만료·미이수 알림(DEC-QMS-WEB-051-4). 유효 이수의 만료 임박·만료와 기한을 넘긴 재교육 과제를 서버가 계산해 이수자 본인의 수신함에 남긴다.
// dedupeKey로 스캔을 몇 번 돌려도 같은 상태는 한 번만 알린다(임박 → 만료로 바뀌면 새 알림, 새 이수로 만료일이 바뀌어도 새 알림). 메일은 보내지 않는다.
// ponytail: 수신함 전용(메일·Slack 없음), 과정당 최근 PASS 5000건·활성 과정 500개까지 스캔. 필요 시 NotificationRelay 연계로 확장.
import { ForbiddenException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import type { ActorContext } from "../auth/qms-auth";
import { sanitizeError } from "../notification/notification.policy";
import { PrismaService } from "../prisma/prisma";
import { expiryAlertKind, retrainingDueAt, retrainingOverdue } from "./training.policy";

const MANAGERS = ["qms:engineer", "qms:reviewer", "qms:approver"];
const FIELDS = { id: true, courseId: true, courseNo: true, traineeId: true, kind: true, dueAt: true, readAt: true, createdAt: true } as const;

@Injectable()
export class TrainingAlertService {
  private readonly logger = new Logger(TrainingAlertService.name);
  private running = false;
  private lastScanAt = 0;
  private readonly scanMs = Math.max(1000, Number(process.env.TRAINING_ALERT_SCAN_MS) || 3_600_000);

  constructor(private readonly prisma: PrismaService) {}

  // 기본은 내 알림. all=true는 관리 역할(engineer·reviewer·approver)만 회사 전체.
  list(actor: ActorContext, all: boolean) {
    if (all && !actor.roles.some((r) => MANAGERS.includes(r))) throw new ForbiddenException("Company-wide alerts need a manager role");
    return this.prisma.trainingAlert.findMany({ where: { companyCode: actor.companyCode, ...(all ? {} : { traineeId: actor.actorId }) }, select: FIELDS, orderBy: { createdAt: "desc" }, take: 200 });
  }
  // 내 알림만 읽음 처리(남의 것은 404).
  async markRead(actor: ActorContext, id: string) {
    const row = await this.prisma.trainingAlert.findFirst({ where: { id, companyCode: actor.companyCode, traineeId: actor.actorId }, select: FIELDS });
    if (!row) throw new NotFoundException("Alert not found");
    if (row.readAt) return row;
    await this.prisma.trainingAlert.updateMany({ where: { id, readAt: null }, data: { readAt: new Date() } });
    return this.prisma.trainingAlert.findFirstOrThrow({ where: { id }, select: FIELDS });
  }

  scanCompany(actor: ActorContext) { return this.scan(new Date(), actor.companyCode); }

  async scan(now = new Date(), companyCode?: string): Promise<{ created: number }> {
    const courses = await this.prisma.trainingCourse.findMany({ where: { active: true, ...(companyCode ? { companyCode } : {}) }, select: { id: true, companyCode: true, courseNo: true }, take: 500 });
    if (!courses.length) return { created: 0 };
    const byId = new Map(courses.map((c) => [c.id, c]));
    const ids = courses.map((c) => c.id);
    const passes = await this.prisma.trainingRecord.findMany({ where: { result: "PASS", courseId: { in: ids } }, orderBy: [{ courseId: "asc" }, { traineeId: "asc" }, { completedAt: "desc" }, { createdAt: "desc" }], distinct: ["courseId", "traineeId"], select: { courseId: true, traineeId: true, expiresAt: true }, take: 5000 });
    const tasks = await this.prisma.retrainingTask.findMany({ where: { status: "OPEN", courseId: { in: ids } }, select: { id: true, courseId: true, traineeId: true, createdAt: true } });
    const open = new Set(tasks.map((t) => `${t.courseId}:${t.traineeId}`));
    const data: { id: string; companyCode: string; courseId: string; courseNo: string; traineeId: string; kind: string; dueAt: Date; dedupeKey: string }[] = [];
    for (const p of passes) {
      if (open.has(`${p.courseId}:${p.traineeId}`) || !p.expiresAt) continue; // 재교육 과제가 열려 있으면 그쪽으로 알린다
      const kind = expiryAlertKind(p.expiresAt, now);
      const c = byId.get(p.courseId);
      if (kind && c) data.push({ id: uuidv7(), companyCode: c.companyCode, courseId: c.id, courseNo: c.courseNo, traineeId: p.traineeId, kind, dueAt: p.expiresAt, dedupeKey: `${c.id}:${p.traineeId}:${kind}:${p.expiresAt.toISOString()}` });
    }
    for (const t of tasks) {
      const c = byId.get(t.courseId);
      if (c && retrainingOverdue(t.createdAt, now)) data.push({ id: uuidv7(), companyCode: c.companyCode, courseId: c.id, courseNo: c.courseNo, traineeId: t.traineeId, kind: "RETRAINING_OVERDUE", dueAt: retrainingDueAt(t.createdAt), dedupeKey: `${c.id}:${t.traineeId}:RETRAINING_OVERDUE:${t.id}` });
    }
    if (!data.length) return { created: 0 };
    const done = await this.prisma.trainingAlert.createMany({ data, skipDuplicates: true });
    return { created: done.count };
  }

  // 주기 실행(main.ts). 겹침 방지·간격 제한.
  async tick(): Promise<void> {
    if (this.running || Date.now() - this.lastScanAt < this.scanMs) return;
    this.running = true;
    try { await this.scan(); this.lastScanAt = Date.now(); }
    catch (error) { this.logger.error(`Training alert scan failed: ${sanitizeError(error)}`); }
    finally { this.running = false; }
  }
}
