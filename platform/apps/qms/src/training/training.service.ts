// P13 필수 교육 과정, 이수·자격 판정, 문서 개정 연동 재교육 트리거를 처리한다.
import { Injectable } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService, problem } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { CreateTrainingCourseDto, RecordTrainingCompletionDto, TriggerRetrainingDto } from "./training.dto";
import { assertQualified, evaluateQualification } from "./training.policy";

@Injectable()
export class TrainingService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  listCourses(actor: ActorContext, targetRole?: string) {
    return this.prisma.trainingCourse.findMany({
      where: { companyCode: actor.companyCode, targetRole: targetRole || undefined },
      include: { _count: { select: { records: true } } },
      orderBy: { courseCode: "asc" },
    });
  }

  async createCourse(actor: ActorContext, dto: CreateTrainingCourseDto) {
    return this.prisma.$transaction(async (tx) => {
      const course = await tx.trainingCourse.create({
        data: {
          id: uuidv7(),
          companyCode: actor.companyCode,
          courseCode: dto.courseCode,
          title: dto.title,
          targetRole: dto.targetRole,
          workCenter: dto.workCenter,
          documentId: dto.documentId,
          documentVersion: dto.documentVersion,
          validityDays: dto.validityDays,
          mandatory: dto.mandatory ?? true,
          createdBy: actor.actorId,
        },
      });
      await this.platform.audit(actor, "CREATE", "TrainingCourse", course.id, undefined, tx);
      return course;
    });
  }

  async recordCompletion(actor: ActorContext, courseId: string, dto: RecordTrainingCompletionDto) {
    const course = await this.prisma.trainingCourse.findFirst({ where: { id: courseId, companyCode: actor.companyCode } });
    if (!course) throw problem(404, "Training course not found");
    const completedAt = new Date(dto.completedAt);
    const expiresAt = new Date(completedAt.getTime() + course.validityDays * 86_400_000);
    return this.prisma.$transaction(async (tx) => {
      const record = await tx.trainingRecord.create({
        data: {
          id: uuidv7(),
          companyCode: actor.companyCode,
          courseId: course.id,
          traineeId: dto.traineeId,
          completedAt,
          expiresAt,
          score: dto.score,
          status: "VALID",
          verifiedBy: actor.actorId,
        },
      });
      await this.platform.audit(actor, "RECORD_TRAINING", "TrainingCourse", course.id, dto.traineeId, tx);
      return record;
    });
  }

  async triggerRetraining(actor: ActorContext, courseId: string, dto: TriggerRetrainingDto) {
    const course = await this.prisma.trainingCourse.findFirst({ where: { id: courseId, companyCode: actor.companyCode } });
    if (!course) throw problem(404, "Training course not found");
    return this.prisma.$transaction(async (tx) => {
      await tx.trainingCourse.update({ where: { id: course.id }, data: { documentVersion: dto.newDocumentVersion } });
      const updated = await tx.trainingRecord.updateMany({
        where: { companyCode: actor.companyCode, courseId: course.id, status: "VALID" },
        data: { status: "RETRAINING_REQUIRED" },
      });
      await this.platform.audit(actor, "TRIGGER_RETRAINING", "TrainingCourse", course.id, dto.reason ?? `doc v${dto.newDocumentVersion}`, tx);
      return { courseId: course.id, documentVersion: dto.newDocumentVersion, affectedTrainees: updated.count };
    });
  }

  async checkQualification(actor: ActorContext, traineeId?: string, workCenter?: string, enforce = false) {
    const subjectId = traineeId || actor.actorId;
    const [courses, records] = await Promise.all([
      this.prisma.trainingCourse.findMany({ where: { companyCode: actor.companyCode, status: "ACTIVE" } }),
      this.prisma.trainingRecord.findMany({ where: { companyCode: actor.companyCode, traineeId: subjectId } }),
    ]);
    const result = evaluateQualification(courses, records, actor.roles, workCenter, new Date());
    if (enforce) assertQualified(result);
    return { traineeId: subjectId, workCenter: workCenter ?? null, ...result };
  }
}
