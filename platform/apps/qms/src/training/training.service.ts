// 교육 과정(역할+문서 매트릭스)·이수 기록(추가 전용)·재교육 과제·자격 상태·검사 차단(P13, DEC-QMS-WEB-039).
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { CreateTrainingCourseDto, CreateTrainingRecordDto, TrainingMatrixQueryDto, UpdateTrainingCourseDto } from "./training.dto";
import { assertInspectionAllowed, assertNotSelfRecord, expiryOf, needsRetraining, nextAssignment, stateSummary, trainingState, type TrainingState } from "./training.policy";

type Db = PrismaService | Prisma.TransactionClient;
type Course = Prisma.TrainingCourseGetPayload<object>;
const json = (value: unknown) => value as Prisma.InputJsonValue;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const roleList = (course: Course) => (Array.isArray(course.targetRoles) ? (course.targetRoles as string[]) : []);
const LATEST = [{ completedAt: "desc" as const }, { createdAt: "desc" as const }];

// 같은 문서의 EFFECTIVE 개정이 바뀌는 순간(문서 발효)과 이수 기록이 겹치지 않게 호출 쪽이 문서 행을 잠근 뒤 쓴다.
async function effectiveRevision(db: Db, companyCode: string, documentId: string | null) {
  if (!documentId) return null;
  return (await db.documentVersion.findFirst({ where: { companyCode, documentId, status: "EFFECTIVE" }, select: { revision: true } }))?.revision ?? null;
}

// 문서가 새 개정으로 EFFECTIVE 될 때 같은 트랜잭션에서 호출한다. 활성 연결 과정이 없으면 아무 일도 하지 않는다.
// 최근 PASS가 이전 개정(또는 개정 정보 없음)인 이수자마다 OPEN 과제를 만든다. 반환: 생성 건수.
export async function emitRetraining(platform: PlatformService, actor: ActorContext, tx: Prisma.TransactionClient, documentId: string, revision: string) {
  const courses = await tx.trainingCourse.findMany({ where: { companyCode: actor.companyCode, documentId, active: true }, select: { id: true, courseNo: true } });
  let total = 0;
  for (const course of courses) {
    const latest = await tx.trainingRecord.findMany({ where: { companyCode: actor.companyCode, courseId: course.id, result: "PASS" }, orderBy: [{ traineeId: "asc" }, ...LATEST], distinct: ["traineeId"], select: { traineeId: true, documentRevision: true } });
    const data = latest.filter((r) => needsRetraining(r.documentRevision, revision)).map((r) => ({ id: uuidv7(), companyCode: actor.companyCode, courseId: course.id, traineeId: r.traineeId, documentRevision: revision }));
    if (!data.length) continue;
    const created = await tx.retrainingTask.createMany({ data, skipDuplicates: true });
    total += created.count;
    await platform.audit(actor, "CREATE", "RetrainingTask", course.id, `${course.courseNo} Rev.${revision}: ${created.count}`, tx, { after: { courseId: course.id, documentRevision: revision, tasks: created.count } });
  }
  return total;
}

// 일일 요약용: 활성 과정의 (과정, 이수자) 쌍 중 재교육 과제가 열려 있거나 최근 PASS가 만료된 쌍의 수(쌍마다 1건). 사람 정보는 돌려주지 않는다.
// ponytail: 회사당 PASS 기록 5000건까지 메모리 집계(초과 시 만료 건수가 적게 잡힘), 넘으면 SQL DISTINCT ON 집계로 전환.
export async function countTrainingIssues(prisma: PrismaService, companyCode: string, now: Date) {
  const courses = await prisma.trainingCourse.findMany({ where: { companyCode, active: true }, select: { id: true } });
  const passes = courses.length ? await prisma.trainingRecord.findMany({ where: { companyCode, result: "PASS", courseId: { in: courses.map((c) => c.id) } }, orderBy: [{ courseId: "asc" }, { traineeId: "asc" }, ...LATEST], distinct: ["courseId", "traineeId"], select: { courseId: true, traineeId: true, expiresAt: true }, take: 5000 }) : [];
  const tasks = courses.length ? await prisma.retrainingTask.findMany({ where: { companyCode, status: "OPEN", courseId: { in: courses.map((c) => c.id) } }, select: { courseId: true, traineeId: true } }) : [];
  const pairs = new Set(tasks.map((t) => `${t.courseId}:${t.traineeId}`));
  for (const p of passes) if (p.expiresAt && p.expiresAt.getTime() < now.getTime()) pairs.add(`${p.courseId}:${p.traineeId}`);
  return pairs.size;
}

@Injectable()
export class TrainingService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  private async get(actor: ActorContext, id: string, db: Db = this.prisma) {
    const row = await db.trainingCourse.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("TrainingCourse not found");
    return row;
  }
  // 연결 문서는 같은 회사 것이어야 한다.
  private async assertDocument(db: Db, companyCode: string, documentId: string | null | undefined) {
    if (documentId && !(await db.controlledDocument.count({ where: { id: documentId, companyCode } }))) throw new UnprocessableEntityException("documentId is not a controlled document in this company");
  }
  // 화면 표시용 연결 문서 요약(문서번호·제목·현재 EFFECTIVE 개정).
  private async withDocument(db: Db, companyCode: string, courses: Course[]) {
    const ids = [...new Set(courses.map((c) => c.documentId).filter((v): v is string => !!v))];
    const docs = ids.length ? await db.controlledDocument.findMany({ where: { companyCode, id: { in: ids } }, select: { id: true, docNo: true, title: true, versions: { where: { status: "EFFECTIVE" }, select: { revision: true } } } }) : [];
    const byId = new Map(docs.map((d) => [d.id, { documentId: d.id, docNo: d.docNo, title: d.title, effectiveRevision: d.versions[0]?.revision ?? null }]));
    return courses.map((c) => ({ ...c, document: c.documentId ? byId.get(c.documentId) ?? null : null }));
  }

  async list(actor: ActorContext) {
    return this.withDocument(this.prisma, actor.companyCode, await this.prisma.trainingCourse.findMany({ where: { companyCode: actor.companyCode }, orderBy: { createdAt: "desc" }, take: 200 }));
  }
  async getCourse(actor: ActorContext, id: string) { return (await this.withDocument(this.prisma, actor.companyCode, [await this.get(actor, id)]))[0]; }

  async create(actor: ActorContext, dto: CreateTrainingCourseDto) {
    await this.assertDocument(this.prisma, actor.companyCode, dto.documentId);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.trainingCourse.create({ data: { id: uuidv7(), companyCode: actor.companyCode, courseNo: dto.courseNo, title: dto.title, targetRoles: json(dto.targetRoles), documentId: dto.documentId ?? null, validityMonths: dto.validityMonths ?? null, blockInspection: dto.blockInspection ?? false, createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`TrainingCourse ${dto.courseNo} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "TrainingCourse", created.id, dto.courseNo, tx, { after: { courseNo: dto.courseNo, targetRoles: dto.targetRoles, documentId: dto.documentId ?? null, validityMonths: dto.validityMonths ?? null, blockInspection: dto.blockInspection ?? false } });
      return created;
    });
    return (await this.withDocument(this.prisma, actor.companyCode, [row]))[0];
  }

  async update(actor: ActorContext, id: string, rawVersion: string | undefined, dto: UpdateTrainingCourseDto) {
    const expected = parseVersion(rawVersion);
    const data: Prisma.TrainingCourseUncheckedUpdateManyInput = {};
    if (dto.title !== undefined) data.title = dto.title;
    if (dto.targetRoles !== undefined) data.targetRoles = json(dto.targetRoles);
    if (dto.documentId !== undefined) data.documentId = dto.documentId;
    if (dto.validityMonths !== undefined) data.validityMonths = dto.validityMonths;
    if (dto.blockInspection !== undefined) data.blockInspection = dto.blockInspection;
    if (dto.active !== undefined) data.active = dto.active;
    if (!Object.keys(data).length) throw new UnprocessableEntityException("No editable field given");
    await this.assertDocument(this.prisma, actor.companyCode, dto.documentId);
    const row = await this.prisma.$transaction(async (tx) => {
      const before = await this.get(actor, id, tx);
      if (before.version !== expected) throw new ConflictException("Version conflict");
      const result = await tx.trainingCourse.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, "UPDATE", "TrainingCourse", id, before.courseNo, tx, { before: Object.fromEntries(Object.keys(data).map((k) => [k, (before as Record<string, unknown>)[k]])), after: data });
      return this.get(actor, id, tx);
    });
    return (await this.withDocument(this.prisma, actor.companyCode, [row]))[0];
  }

  // 이수 기록(추가 전용). 본인 기록 403, 같은 회사 미지의 이수자 422, 미래 이수일 422, 비활성 과정 409.
  // 연결 문서 행을 FOR SHARE로 잡아 문서 발효(FOR UPDATE)와 직렬화한다 → 개정 스냅샷과 재교육 과제 생성이 어긋나지 않는다.
  async addRecord(actor: ActorContext, courseId: string, dto: CreateTrainingRecordDto) {
    assertNotSelfRecord(actor.actorId, dto.traineeId);
    const completedAt = dto.completedAt ? new Date(dto.completedAt) : new Date();
    if (Number.isNaN(completedAt.getTime())) throw new UnprocessableEntityException("completedAt is not a valid date");
    if (completedAt.getTime() > Date.now() + 300_000) throw new UnprocessableEntityException("completedAt cannot be in the future");
    return this.prisma.$transaction(async (tx) => {
      const course = await this.get(actor, courseId, tx);
      if (!course.active) throw new ConflictException("TrainingCourse is inactive");
      return this.recordInTx(tx, actor, course, dto.traineeId, dto.result, completedAt);
    });
  }
  // 이수 기록 한 건을 호출 쪽 트랜잭션 안에서 만든다(이수 기록 API·회차 출석 처리가 공유). 과정 활성 여부·본인 기록 금지는 호출 쪽이 먼저 확인한다.
  async recordInTx(tx: Prisma.TransactionClient, actor: ActorContext, course: Course, traineeId: string, result: "PASS" | "FAIL", completedAt: Date) {
    if (!(await tx.actorDirectory.count({ where: { companyCode: actor.companyCode, actorId: traineeId } }))) throw new UnprocessableEntityException(`Trainee ${traineeId} is not a known QMS user in this company`);
    // 소급 기록 금지: 최신 판정·개정 스냅샷·재교육 종결이 어긋나지 않도록 이수일은 그 이수자의 마지막 기록보다 앞설 수 없다.
    const last = await tx.trainingRecord.findFirst({ where: { companyCode: actor.companyCode, courseId: course.id, traineeId }, orderBy: LATEST, select: { completedAt: true } });
    if (last && completedAt.getTime() < last.completedAt.getTime()) throw new UnprocessableEntityException("completedAt cannot be earlier than the trainee's latest record for this course");
    if (course.documentId) await tx.$queryRaw`SELECT id FROM qms.controlled_documents WHERE id = ${course.documentId}::uuid FOR SHARE`;
    const documentRevision = await effectiveRevision(tx, actor.companyCode, course.documentId);
    const expiresAt = result === "PASS" ? expiryOf(completedAt, course.validityMonths) : null;
    const row = await tx.trainingRecord.create({ data: { id: uuidv7(), companyCode: actor.companyCode, courseId: course.id, traineeId, completedAt, result, documentRevision, expiresAt, recordedBy: actor.actorId } });
    let closed = 0;
    if (result === "PASS") closed = (await tx.retrainingTask.updateMany({ where: { companyCode: actor.companyCode, courseId: course.id, traineeId, status: "OPEN" }, data: { status: "DONE", closedAt: new Date() } })).count;
    await this.platform.audit(actor, "CREATE", "TrainingRecord", row.id, `${course.courseNo} ${result}`, tx, { after: { courseId: course.id, traineeId, result, documentRevision, expiresAt, closedTasks: closed } });
    return row;
  }
  async listRecords(actor: ActorContext, courseId: string) {
    await this.get(actor, courseId);
    return this.prisma.trainingRecord.findMany({ where: { companyCode: actor.companyCode, courseId }, orderBy: LATEST, take: 500 });
  }

  // 이수자 한 명의 과정별 상태(최근 PASS·열린 과제 기준).
  private async statesFor(db: Db, companyCode: string, traineeId: string, courseIds: string[], now: Date) {
    const out = new Map<string, { state: TrainingState; latestPass: { completedAt: Date; expiresAt: Date | null; documentRevision: string | null } | null }>();
    if (!courseIds.length) return out;
    const passes = await db.trainingRecord.findMany({ where: { companyCode, traineeId, result: "PASS", courseId: { in: courseIds } }, orderBy: [{ courseId: "asc" }, ...LATEST], distinct: ["courseId"], select: { courseId: true, completedAt: true, expiresAt: true, documentRevision: true } });
    const open = new Set((await db.retrainingTask.findMany({ where: { companyCode, traineeId, status: "OPEN", courseId: { in: courseIds } }, select: { courseId: true } })).map((t) => t.courseId));
    const pass = new Map(passes.map((p) => [p.courseId, p]));
    for (const id of courseIds) { const p = pass.get(id) ?? null; out.set(id, { state: trainingState(p, open.has(id), now), latestPass: p ? { completedAt: p.completedAt, expiresAt: p.expiresAt, documentRevision: p.documentRevision } : null }); }
    return out;
  }

  // 내 역할을 대상으로 하는 활성 과정 전부와 내 상태.
  async me(actor: ActorContext) {
    const courses = (await this.prisma.trainingCourse.findMany({ where: { companyCode: actor.companyCode, active: true }, orderBy: { courseNo: "asc" }, take: 500 })).filter((c) => roleList(c).some((r) => actor.roles.includes(r)));
    const states = await this.statesFor(this.prisma, actor.companyCode, actor.actorId, courses.map((c) => c.id), new Date());
    const docs = new Map((await this.withDocument(this.prisma, actor.companyCode, courses)).map((c) => [c.id, c.document]));
    return courses.map((c) => { const s = states.get(c.id)!; return { courseId: c.id, courseNo: c.courseNo, title: c.title, blockInspection: c.blockInspection, validityMonths: c.validityMonths, document: docs.get(c.id) ?? null, state: s.state, completedAt: s.latestPass?.completedAt ?? null, expiresAt: s.latestPass?.expiresAt ?? null, documentRevision: s.latestPass?.documentRevision ?? null }; });
  }

  // 과정별 이수자 현황: 기록·재교육 과제가 있는 사람 + 회차에 배정된 사람(이수 기록이 없어도). courseId 생략 시 활성 과정 전부, state로 거를 수 있다.
  // 대상 역할 보유자는 ActorDirectory에 역할이 없어 계산할 수 없으므로 '배정'을 대상자 근거로 쓴다.
  // ponytail: 과정당 기록·배정 5000건까지 메모리 집계, 넘으면 SQL 집계로 전환.
  async matrix(actor: ActorContext, q: TrainingMatrixQueryDto) {
    const courses = q.courseId ? [await this.get(actor, q.courseId)] : await this.prisma.trainingCourse.findMany({ where: { companyCode: actor.companyCode, active: true }, orderBy: { courseNo: "asc" }, take: 200 });
    const now = new Date();
    const result = [];
    for (const course of courses) {
      const records = await this.prisma.trainingRecord.findMany({ where: { companyCode: actor.companyCode, courseId: course.id }, orderBy: LATEST, take: 5000 });
      const tasks = await this.prisma.retrainingTask.findMany({ where: { companyCode: actor.companyCode, courseId: course.id, status: "OPEN" }, select: { traineeId: true, documentRevision: true } });
      const enrollments = await this.prisma.trainingEnrollment.findMany({ where: { companyCode: actor.companyCode, courseId: course.id, attendance: { in: ["ENROLLED", "ATTENDED"] } }, take: 5000 });
      const sessions = enrollments.length ? await this.prisma.trainingSession.findMany({ where: { companyCode: actor.companyCode, id: { in: [...new Set(enrollments.map((e) => e.sessionId))] }, status: "PLANNED" }, select: { id: true, startsAt: true } }) : [];
      const sessionAt = new Map(sessions.map((s) => [s.id, s.startsAt]));
      const hasExam = (await this.prisma.trainingExam.count({ where: { companyCode: actor.companyCode, courseId: course.id } })) > 0;
      const ids = [...new Set([...records.map((r) => r.traineeId), ...tasks.map((t) => t.traineeId), ...enrollments.map((e) => e.traineeId)])];
      const names = new Map((ids.length ? await this.prisma.actorDirectory.findMany({ where: { companyCode: actor.companyCode, actorId: { in: ids } }, select: { actorId: true, displayName: true } }) : []).map((a) => [a.actorId, a.displayName]));
      const all = ids.map((traineeId) => {
        const mine = records.filter((r) => r.traineeId === traineeId); // 최신순
        const latest = mine[0] ?? null, pass = mine.find((r) => r.result === "PASS") ?? null, task = tasks.find((t) => t.traineeId === traineeId) ?? null;
        const own = enrollments.filter((e) => e.traineeId === traineeId);
        const planned = nextAssignment(own.filter((e) => e.attendance === "ENROLLED" && sessionAt.has(e.sessionId)).map((e) => ({ sessionId: e.sessionId, startsAt: sessionAt.get(e.sessionId)! })));
        // 시험이 있는 과정에서 출석했지만 그 뒤 합격하지 않은 사람 = 응시 대기.
        const lastAttended = own.filter((e) => e.attendance === "ATTENDED" && e.decidedAt).map((e) => e.decidedAt!.getTime()).sort((a, b) => b - a)[0];
        const awaitingExam = hasExam && lastAttended !== undefined && (!pass || pass.completedAt.getTime() < lastAttended);
        return { traineeId, displayName: names.get(traineeId) ?? null, state: trainingState(pass, !!task, now), latestResult: latest?.result ?? null, latestCompletedAt: latest?.completedAt ?? null, expiresAt: pass?.expiresAt ?? null, documentRevision: pass?.documentRevision ?? null, retrainingRevision: task?.documentRevision ?? null, nextSession: planned, awaitingExam };
      }).sort((a, b) => a.traineeId.localeCompare(b.traineeId));
      const trainees = q.state ? all.filter((t) => t.state === q.state) : all;
      result.push({ courseId: course.id, courseNo: course.courseNo, title: course.title, active: course.active, summary: stateSummary(all.map((t) => t.state)), trainees });
    }
    return result;
  }

  // 검사 결과 저장 직전 호출: 검사원이 '검사 차단' 과정의 유효 이수가 없으면 403(과정 번호 명시). 그 외 동작은 바꾸지 않는다.
  async assertInspectionAllowed(actor: ActorContext) {
    if (!actor.roles.includes("qms:inspector")) return;
    const courses = (await this.prisma.trainingCourse.findMany({ where: { companyCode: actor.companyCode, active: true, blockInspection: true }, take: 200 })).filter((c) => roleList(c).includes("qms:inspector"));
    if (!courses.length) return;
    const states = await this.statesFor(this.prisma, actor.companyCode, actor.actorId, courses.map((c) => c.id), new Date());
    assertInspectionAllowed(actor.roles, courses, new Map([...states].map(([id, s]) => [id, s.state])));
  }
}
