// 과정별 시험(DEC-QMS-WEB-051-2). 객관식 단일 정답·서버 채점·정답 비노출·재응시 상한. 응시 결과는 같은 트랜잭션에서 이수 기록(PASS/FAIL)이 된다.
// 응시 자격: 출석 처리(ATTENDED) 후, 그 뒤 PASS 전. 응시 횟수는 마지막 출석 이후만 센다(재출석 시 초기화). 시험 행 FOR UPDATE로 동시 응시를 직렬화한다.
// ponytail: 문항 은행·무작위 출제·응시 시간 제한 없음. 필요 시 문항 풀·타이머를 추가.
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { PutTrainingExamDto, SubmitExamDto } from "./training.dto";
import { assertAnswersShape, assertExamQuestions, examEligibility, examResult, scoreExam, type ExamQuestion } from "./training.policy";
import { TrainingService } from "./training.service";

type Db = PrismaService | Prisma.TransactionClient;
const questionsOf = (value: unknown) => value as ExamQuestion[];

@Injectable()
export class TrainingExamService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly training: TrainingService) {}

  private async course(db: Db, actor: ActorContext, courseId: string) {
    const row = await db.trainingCourse.findFirst({ where: { id: courseId, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("TrainingCourse not found");
    return row;
  }
  private async exam(db: Db, actor: ActorContext, courseId: string) {
    const row = await db.trainingExam.findFirst({ where: { courseId, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("TrainingExam not found");
    return row;
  }
  // 본인의 응시 자격: 마지막 출석 시각·마지막 PASS 시각·그 출석 이후 응시 수.
  private async standing(db: Db, actor: ActorContext, courseId: string, maxAttempts: number) {
    const attended = await db.trainingEnrollment.findFirst({ where: { companyCode: actor.companyCode, courseId, traineeId: actor.actorId, attendance: "ATTENDED" }, orderBy: { decidedAt: "desc" }, select: { decidedAt: true } });
    const attendedAt = attended?.decidedAt ?? null;
    const pass = await db.trainingRecord.findFirst({ where: { companyCode: actor.companyCode, courseId, traineeId: actor.actorId, result: "PASS" }, orderBy: { completedAt: "desc" }, select: { completedAt: true } });
    const since = attendedAt ? await db.trainingExamAttempt.count({ where: { companyCode: actor.companyCode, courseId, traineeId: actor.actorId, createdAt: { gte: attendedAt } } }) : 0;
    return examEligibility(attendedAt, pass?.completedAt ?? null, since, maxAttempts);
  }

  // 시험 정의 전체 교체(없으면 생성). 이미 치른 응시에는 영향 없다(응시 당시 채점 결과가 남는다).
  async put(actor: ActorContext, courseId: string, dto: PutTrainingExamDto) {
    assertExamQuestions(dto.questions);
    return this.prisma.$transaction(async (tx) => {
      const course = await this.course(tx, actor, courseId);
      await tx.$queryRaw`SELECT id FROM qms.training_courses WHERE id = ${courseId}::uuid FOR UPDATE`;
      const before = await tx.trainingExam.findFirst({ where: { courseId, companyCode: actor.companyCode } });
      const data = { passScore: dto.passScore, maxAttempts: dto.maxAttempts, questions: dto.questions as unknown as Prisma.InputJsonValue };
      const row = before
        ? await tx.trainingExam.update({ where: { id: before.id }, data: { ...data, version: { increment: 1 } } })
        : await tx.trainingExam.create({ data: { id: uuidv7(), companyCode: actor.companyCode, courseId, createdBy: actor.actorId, ...data } });
      await this.platform.audit(actor, before ? "UPDATE" : "CREATE", "TrainingExam", row.id, course.courseNo, tx, { before: before ? { passScore: before.passScore, maxAttempts: before.maxAttempts, questions: before.questions as unknown } : undefined, after: { passScore: row.passScore, maxAttempts: row.maxAttempts, questions: dto.questions } });
      return row;
    });
  }

  // 정답 포함 전체(출제자·검토자용).
  async get(actor: ActorContext, courseId: string) {
    await this.course(this.prisma, actor, courseId);
    return this.exam(this.prisma, actor, courseId);
  }

  // 응시자용: 정답 제외 문항 + 내 응시 자격.
  async take(actor: ActorContext, courseId: string) {
    await this.course(this.prisma, actor, courseId);
    const exam = await this.exam(this.prisma, actor, courseId);
    const st = await this.standing(this.prisma, actor, courseId, exam.maxAttempts);
    return { examId: exam.id, passScore: exam.passScore, maxAttempts: exam.maxAttempts, questions: questionsOf(exam.questions).map((q) => ({ text: q.text, choices: q.choices })), ...st };
  }

  async submit(actor: ActorContext, courseId: string, dto: SubmitExamDto) {
    return this.prisma.$transaction(async (tx) => {
      const course = await this.course(tx, actor, courseId);
      const found = await this.exam(tx, actor, courseId);
      await tx.$queryRaw`SELECT id FROM qms.training_exams WHERE id = ${found.id}::uuid FOR UPDATE`;
      const exam = await this.exam(tx, actor, courseId); // 잠근 뒤 최신 정의로 채점
      if (!course.active) throw new ConflictException("TrainingCourse is inactive");
      const questions = questionsOf(exam.questions);
      assertAnswersShape(dto.answers, questions);
      const st = await this.standing(tx, actor, courseId, exam.maxAttempts);
      if (!st.eligible) throw new ConflictException(`Exam not available: ${st.reason}`);
      const { score } = scoreExam(dto.answers, questions);
      const result = examResult(score, exam.passScore);
      const record = await this.training.recordInTx(tx, actor, course, actor.actorId, result, new Date());
      const attempt = await tx.trainingExamAttempt.create({ data: { id: uuidv7(), companyCode: actor.companyCode, examId: exam.id, courseId, traineeId: actor.actorId, score, result, answers: dto.answers as unknown as Prisma.InputJsonValue, recordId: record.id } });
      await this.platform.audit(actor, "CREATE", "TrainingExamAttempt", attempt.id, `${course.courseNo} ${result} ${score}`, tx, { after: { courseId, score, result, recordId: record.id } });
      return { attemptId: attempt.id, score, result, passScore: exam.passScore, attemptsLeft: result === "PASS" ? 0 : st.attemptsLeft - 1, recordId: record.id };
    });
  }
}
