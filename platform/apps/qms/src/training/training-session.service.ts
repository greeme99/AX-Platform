// 교육 회차(계획·일정)·배정·출석·취소(DEC-QMS-WEB-051-1). 출석 처리 시 이수 기록(PASS)을 같은 트랜잭션에서 만든다.
// 배정·출석·취소는 회차 행 FOR UPDATE로 직렬화한다(정원 초과·이중 출석 방지).
// ponytail: 시험이 붙은 과정은 2단계에서 출석만 기록하고 판정은 시험이 한다. 회차 수정(일시 변경)은 취소 후 재등록.
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { CreateTrainingSessionDto, EnrollTraineesDto, RecordAttendanceDto } from "./training.dto";
import { assertAttendanceOpen, assertEnrollable, assertNotSelfRecord, assertSessionStart } from "./training.policy";
import { TrainingService } from "./training.service";

type Tx = Prisma.TransactionClient;

@Injectable()
export class TrainingSessionService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly training: TrainingService) {}

  private async course(db: Tx | PrismaService, actor: ActorContext, courseId: string) {
    const row = await db.trainingCourse.findFirst({ where: { id: courseId, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("TrainingCourse not found");
    return row;
  }
  // 회차 행을 잠그고 읽는다. 다른 회사·없는 회차는 404.
  private async lockSession(tx: Tx, actor: ActorContext, id: string) {
    await tx.$queryRaw`SELECT id FROM qms.training_sessions WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.trainingSession.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("TrainingSession not found");
    return row;
  }

  async create(actor: ActorContext, courseId: string, dto: CreateTrainingSessionDto) {
    const startsAt = new Date(dto.startsAt);
    assertSessionStart(startsAt, new Date());
    return this.prisma.$transaction(async (tx) => {
      const course = await this.course(tx, actor, courseId);
      if (!course.active) throw new ConflictException("TrainingCourse is inactive");
      const row = await tx.trainingSession.create({ data: { id: uuidv7(), companyCode: actor.companyCode, courseId, startsAt, location: dto.location ?? null, instructor: dto.instructor ?? null, capacity: dto.capacity, createdBy: actor.actorId } });
      await this.platform.audit(actor, "CREATE", "TrainingSession", row.id, course.courseNo, tx, { after: { courseId, startsAt, capacity: dto.capacity, location: row.location, instructor: row.instructor } });
      return { ...row, enrolled: 0 };
    });
  }

  async list(actor: ActorContext, courseId: string) {
    await this.course(this.prisma, actor, courseId);
    const sessions = await this.prisma.trainingSession.findMany({ where: { companyCode: actor.companyCode, courseId }, orderBy: { startsAt: "desc" }, take: 200 });
    const counts = sessions.length ? await this.prisma.trainingEnrollment.groupBy({ by: ["sessionId"], where: { companyCode: actor.companyCode, sessionId: { in: sessions.map((s) => s.id) } }, _count: { _all: true } }) : [];
    const byId = new Map(counts.map((c) => [c.sessionId, c._count._all]));
    return sessions.map((s) => ({ ...s, enrolled: byId.get(s.id) ?? 0 }));
  }

  async listEnrollments(actor: ActorContext, sessionId: string) {
    const session = await this.prisma.trainingSession.findFirst({ where: { id: sessionId, companyCode: actor.companyCode } });
    if (!session) throw new NotFoundException("TrainingSession not found");
    const rows = await this.prisma.trainingEnrollment.findMany({ where: { companyCode: actor.companyCode, sessionId }, orderBy: { createdAt: "asc" }, take: 500 });
    const names = new Map((rows.length ? await this.prisma.actorDirectory.findMany({ where: { companyCode: actor.companyCode, actorId: { in: rows.map((r) => r.traineeId) } }, select: { actorId: true, displayName: true } }) : []).map((a) => [a.actorId, a.displayName]));
    return rows.map((r) => ({ ...r, displayName: names.get(r.traineeId) ?? null }));
  }

  // 내가 배정된 회차(최근 순). 본인 것만.
  async mine(actor: ActorContext) {
    const rows = await this.prisma.trainingEnrollment.findMany({ where: { companyCode: actor.companyCode, traineeId: actor.actorId }, orderBy: { createdAt: "desc" }, take: 200 });
    const sessions = rows.length ? await this.prisma.trainingSession.findMany({ where: { companyCode: actor.companyCode, id: { in: rows.map((r) => r.sessionId) } } }) : [];
    const courses = sessions.length ? await this.prisma.trainingCourse.findMany({ where: { companyCode: actor.companyCode, id: { in: [...new Set(sessions.map((s) => s.courseId))] } }, select: { id: true, courseNo: true, title: true } }) : [];
    const sById = new Map(sessions.map((s) => [s.id, s])), cById = new Map(courses.map((c) => [c.id, c]));
    return rows.map((r) => { const s = sById.get(r.sessionId); const c = s ? cById.get(s.courseId) : undefined; return { sessionId: r.sessionId, courseId: r.courseId, courseNo: c?.courseNo ?? null, title: c?.title ?? null, startsAt: s?.startsAt ?? null, location: s?.location ?? null, sessionStatus: s?.status ?? null, attendance: r.attendance }; });
  }

  // 배정: 이미 배정된 사람은 건너뛰고(멱등), 새로 더할 인원이 남은 자리를 넘으면 409. 모르는 사용자는 422.
  async enroll(actor: ActorContext, sessionId: string, dto: EnrollTraineesDto) {
    return this.prisma.$transaction(async (tx) => {
      const session = await this.lockSession(tx, actor, sessionId);
      const course = await this.course(tx, actor, session.courseId);
      if (!course.active) throw new ConflictException("TrainingCourse is inactive");
      const known = await tx.actorDirectory.findMany({ where: { companyCode: actor.companyCode, actorId: { in: dto.traineeIds } }, select: { actorId: true } });
      const knownSet = new Set(known.map((k) => k.actorId));
      const unknown = dto.traineeIds.filter((t) => !knownSet.has(t));
      if (unknown.length) throw new UnprocessableEntityException(`Unknown QMS users in this company: ${unknown.join(", ")}`);
      const existing = new Set((await tx.trainingEnrollment.findMany({ where: { sessionId, traineeId: { in: dto.traineeIds } }, select: { traineeId: true } })).map((e) => e.traineeId));
      const fresh = dto.traineeIds.filter((t) => !existing.has(t));
      const taken = await tx.trainingEnrollment.count({ where: { sessionId } });
      assertEnrollable(session.status, session.capacity, taken, fresh.length);
      if (fresh.length) {
        await tx.trainingEnrollment.createMany({ data: fresh.map((traineeId) => ({ id: uuidv7(), companyCode: actor.companyCode, sessionId, courseId: session.courseId, traineeId, createdBy: actor.actorId })) });
        await this.platform.audit(actor, "CREATE", "TrainingEnrollment", sessionId, course.courseNo, tx, { after: { sessionId, traineeIds: fresh } });
      }
      return { added: fresh.length, skipped: dto.traineeIds.length - fresh.length, enrolled: taken + fresh.length, capacity: session.capacity };
    });
  }

  // 출석 처리: 시작 시각이 지난 PLANNED 회차의 ENROLLED만 대상(이미 처리됨 409, 배정 안 됨 422, 본인 항목 403, 같은 사람 중복 422).
  // attended=true → 이수 기록 PASS 생성·ATTENDED, false → ABSENT. 한 건이라도 실패하면 전부 롤백.
  async attendance(actor: ActorContext, sessionId: string, dto: RecordAttendanceDto) {
    const ids = dto.entries.map((e) => e.traineeId);
    if (new Set(ids).size !== ids.length) throw new UnprocessableEntityException("Duplicate traineeId in entries");
    for (const id of ids) assertNotSelfRecord(actor.actorId, id);
    return this.prisma.$transaction(async (tx) => {
      const session = await this.lockSession(tx, actor, sessionId);
      assertAttendanceOpen(session.status, session.startsAt, new Date());
      const course = await this.course(tx, actor, session.courseId);
      if (!course.active && dto.entries.some((e) => e.attended)) throw new ConflictException("TrainingCourse is inactive");
      const rows = await tx.trainingEnrollment.findMany({ where: { sessionId, traineeId: { in: ids } } });
      const byTrainee = new Map(rows.map((r) => [r.traineeId, r]));
      for (const e of dto.entries) {
        const row = byTrainee.get(e.traineeId);
        if (!row) throw new UnprocessableEntityException(`Trainee ${e.traineeId} is not enrolled in this session`);
        if (row.attendance !== "ENROLLED") throw new ConflictException(`Attendance for ${e.traineeId} is already recorded`);
      }
      // 시험이 있는 과정은 출석만 기록하고 이수 판정은 시험(응시)이 한다.
      const hasExam = (await tx.trainingExam.count({ where: { courseId: course.id } })) > 0;
      let attended = 0, absent = 0;
      for (const e of dto.entries) {
        const row = byTrainee.get(e.traineeId)!;
        const record = e.attended && !hasExam ? await this.training.recordInTx(tx, actor, course, e.traineeId, "PASS", new Date()) : null;
        const done = await tx.trainingEnrollment.updateMany({ where: { id: row.id, attendance: "ENROLLED" }, data: { attendance: e.attended ? "ATTENDED" : "ABSENT", recordId: record?.id ?? null, decidedAt: new Date() } });
        if (done.count !== 1) throw new ConflictException(`Attendance for ${e.traineeId} is already recorded`);
        if (e.attended) attended++; else absent++;
      }
      await this.platform.audit(actor, "UPDATE", "TrainingSession", sessionId, `${course.courseNo} attendance`, tx, { after: { attended, absent, traineeIds: ids } });
      return { attended, absent };
    });
  }

  // 취소: PLANNED만. 이미 출석 처리된 사람이 있으면 취소할 수 없다(이수 기록과 어긋남).
  async cancel(actor: ActorContext, sessionId: string) {
    return this.prisma.$transaction(async (tx) => {
      const session = await this.lockSession(tx, actor, sessionId);
      if (session.status !== "PLANNED") throw new ConflictException("Session is not planned");
      if (await tx.trainingEnrollment.count({ where: { sessionId, attendance: { not: "ENROLLED" } } })) throw new ConflictException("Session has recorded attendance and cannot be cancelled");
      await tx.trainingSession.update({ where: { id: sessionId }, data: { status: "CANCELLED" } });
      await this.platform.audit(actor, "UPDATE", "TrainingSession", sessionId, "cancel", tx, { before: { status: "PLANNED" }, after: { status: "CANCELLED" } });
      return { id: sessionId, status: "CANCELLED" };
    });
  }
}
