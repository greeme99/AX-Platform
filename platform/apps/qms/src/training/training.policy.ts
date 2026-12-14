// P13 교육체계의 유효 이수 판정·만료일·직무분리·검사 차단 규칙을 순수 함수로 고정한다(DEC-QMS-WEB-039).
import { BadRequestException, ConflictException, ForbiddenException, UnprocessableEntityException } from "@nestjs/common";
import { problem } from "../common/platform";

export const TARGET_ROLES = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:inspector", "qms:effectiveness-reviewer", "qms:viewer"] as const;
export const RESULTS = ["PASS", "FAIL"] as const;
export type TrainingState = "QUALIFIED" | "EXPIRING" | "EXPIRED" | "RETRAINING" | "MISSING";
export const EXPIRING_DAYS = 30;
const DAY_MS = 86_400_000;

// 이수일 + 유효기간(개월). 말일 초과는 그 달 말일로 맞춘다(1/31 + 1개월 = 2/28).
export function expiryOf(completedAt: Date, validityMonths: number | null | undefined): Date | null {
  if (!validityMonths) return null;
  const d = new Date(completedAt.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + validityMonths);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

// 열린 재교육 과제가 있으면 RETRAINING, PASS가 없으면 MISSING, 만료일이 지났으면 EXPIRED, 30일 이내면 EXPIRING.
export function trainingState(latestPass: { expiresAt: Date | null } | null | undefined, openTask: boolean, now: Date): TrainingState {
  if (openTask) return "RETRAINING";
  if (!latestPass) return "MISSING";
  if (!latestPass.expiresAt) return "QUALIFIED";
  const left = latestPass.expiresAt.getTime() - now.getTime();
  return left < 0 ? "EXPIRED" : left <= EXPIRING_DAYS * DAY_MS ? "EXPIRING" : "QUALIFIED";
}

// 본인 이수 기록은 불가(직무분리).
export function assertNotSelfRecord(actorId: string, traineeId: string) {
  if (actorId === traineeId) throw new ForbiddenException("Self training record is forbidden");
}

// 새 개정이 EFFECTIVE 되면 최근 PASS가 다른(이전) 개정이거나 개정 정보가 없는 이수자가 재교육 대상이다.
export const needsRetraining = (passRevision: string | null | undefined, newRevision: string) => passRevision !== newRevision;

export interface BlockCourse { id: string; courseNo: string; active: boolean; blockInspection: boolean; targetRoles: unknown }
const targets = (c: BlockCourse, role: string) => Array.isArray(c.targetRoles) && c.targetRoles.includes(role);
export const isInspectionBlocker = (c: BlockCourse) => c.active && c.blockInspection && targets(c, "qms:inspector");

// 검사 차단 과정(검사원 대상) 중 이수자 상태가 QUALIFIED·EXPIRING이 아닌 과정 번호. 검사원 역할이 아니면 빈 배열.
export function blockingCourseNos(roles: string[], courses: BlockCourse[], states: ReadonlyMap<string, TrainingState>): string[] {
  if (!roles.includes("qms:inspector")) return [];
  return courses.filter(isInspectionBlocker).filter((c) => { const s = states.get(c.id) ?? "MISSING"; return s !== "QUALIFIED" && s !== "EXPIRING"; }).map((c) => c.courseNo).sort();
}

export function assertInspectionAllowed(roles: string[], courses: BlockCourse[], states: ReadonlyMap<string, TrainingState>) {
  const nos = blockingCourseNos(roles, courses, states);
  if (nos.length) throw problem(403, "Training required", `Inspection is blocked until required training is valid: ${nos.join(", ")}`);
}

// 교육 회차(DEC-QMS-WEB-051). 시작 시각은 과거 30일~미래 400일 안(소급 등록 허용, 오입력 차단).
export const SESSION_STATUS = ["PLANNED", "CANCELLED"] as const;
export const SESSION_BATCH_MAX = 50;
const SESSION_PAST_MS = 30 * DAY_MS, SESSION_FUTURE_MS = 400 * DAY_MS;
export function assertSessionStart(startsAt: Date, now: Date) {
  const diff = startsAt.getTime() - now.getTime();
  if (Number.isNaN(diff)) throw new UnprocessableEntityException("startsAt is not a valid date");
  if (diff < -SESSION_PAST_MS || diff > SESSION_FUTURE_MS) throw new UnprocessableEntityException("startsAt must be within 30 days past and 400 days future");
}
// 배정: PLANNED 회차만, 새로 더할 인원이 남은 자리 이하여야 한다.
export function assertEnrollable(status: string, capacity: number, taken: number, adding: number) {
  if (status !== "PLANNED") throw new ConflictException("Session is not open for enrollment");
  if (adding > capacity - taken) throw new ConflictException("Session capacity exceeded");
}
// 출석 처리: PLANNED 회차이고 시작 시각이 지났어야 한다.
export function assertAttendanceOpen(status: string, startsAt: Date, now: Date) {
  if (status !== "PLANNED") throw new ConflictException("Session is not open for attendance");
  if (startsAt.getTime() > now.getTime()) throw new ConflictException("Session has not started yet");
}

// 시험(DEC-QMS-WEB-051-2). 문항 2~50개·보기 2~6개·단일 정답(보기 번호), 합격선 1~100(%)·재응시 1~10회.
export interface ExamQuestion { text: string; choices: string[]; answer: number }
export const EXAM_QUESTIONS_MAX = 50, EXAM_CHOICES_MAX = 6;
export function assertExamQuestions(questions: ExamQuestion[]) {
  questions.forEach((q, i) => { if (q.answer < 0 || q.answer >= q.choices.length) throw new UnprocessableEntityException(`Question ${i + 1}: answer must be a valid choice index`); if (new Set(q.choices.map((c) => c.trim())).size !== q.choices.length) throw new UnprocessableEntityException(`Question ${i + 1}: choices must be distinct`); });
}
// 응답은 문항 수와 같은 길이의 보기 번호 배열이어야 한다(비어 있거나 범위 밖이면 400, 시도 횟수에 넣지 않는다).
export function assertAnswersShape(answers: number[], questions: ExamQuestion[]) {
  if (answers.length !== questions.length) throw new BadRequestException("answers must have one entry per question");
  answers.forEach((a, i) => { if (!Number.isInteger(a) || a < 0 || a >= questions[i].choices.length) throw new BadRequestException(`answers[${i}] is not a valid choice index`); });
}
// 정수 점수 = 반올림(정답 수 / 문항 수 × 100). 합격은 점수 ≥ 합격선.
export function scoreExam(answers: number[], questions: ExamQuestion[]): { correct: number; total: number; score: number } {
  const correct = questions.reduce((n, q, i) => n + (answers[i] === q.answer ? 1 : 0), 0);
  return { correct, total: questions.length, score: Math.round((correct / questions.length) * 100) };
}
export const examResult = (score: number, passScore: number): "PASS" | "FAIL" => (score >= passScore ? "PASS" : "FAIL");
// 응시 자격: 마지막 출석 처리(ATTENDED)가 있고, 그 뒤로 PASS가 없어야 한다. 응시 횟수는 마지막 출석 이후 시도만 센다.
export function examEligibility(attendedAt: Date | null, latestPassAt: Date | null, attemptsSince: number, maxAttempts: number): { eligible: boolean; reason: string | null; attemptsLeft: number } {
  const attemptsLeft = Math.max(0, maxAttempts - attemptsSince);
  if (!attendedAt) return { eligible: false, reason: "ATTENDANCE_REQUIRED", attemptsLeft };
  if (latestPassAt && latestPassAt.getTime() >= attendedAt.getTime()) return { eligible: false, reason: "ALREADY_PASSED", attemptsLeft };
  if (attemptsLeft === 0) return { eligible: false, reason: "NO_ATTEMPTS_LEFT", attemptsLeft };
  return { eligible: true, reason: null, attemptsLeft };
}

// 역량 매트릭스(DEC-QMS-WEB-051-3). 과정 하나의 상태별 인원 수.
export const TRAINING_STATES: TrainingState[] = ["QUALIFIED", "EXPIRING", "EXPIRED", "RETRAINING", "MISSING"];
export function stateSummary(states: TrainingState[]): Record<TrainingState, number> {
  const out = { QUALIFIED: 0, EXPIRING: 0, EXPIRED: 0, RETRAINING: 0, MISSING: 0 } as Record<TrainingState, number>;
  for (const s of states) out[s]++;
  return out;
}
// 배정된 사람이 이수 기록이 없어도 매트릭스에 나오도록: 가장 이른 미래 회차(PLANNED·ENROLLED)를 고른다.
export function nextAssignment<T extends { startsAt: Date }>(sessions: T[]): T | null {
  return sessions.length ? sessions.reduce((a, b) => (b.startsAt.getTime() < a.startsAt.getTime() ? b : a)) : null;
}

// 만료·미이수 알림(DEC-QMS-WEB-051-4). 만료 30일 전부터 EXPIRING, 지나면 EXPIRED, 재교육 과제가 30일 넘게 열려 있으면 RETRAINING_OVERDUE.
export const RETRAINING_DUE_DAYS = 30;
export type TrainingAlertKind = "EXPIRING" | "EXPIRED" | "RETRAINING_OVERDUE";
export function expiryAlertKind(expiresAt: Date | null | undefined, now: Date): "EXPIRING" | "EXPIRED" | null {
  if (!expiresAt) return null;
  const left = expiresAt.getTime() - now.getTime();
  if (left < 0) return "EXPIRED";
  return left <= EXPIRING_DAYS * DAY_MS ? "EXPIRING" : null;
}
export const retrainingDueAt = (createdAt: Date) => new Date(createdAt.getTime() + RETRAINING_DUE_DAYS * DAY_MS);
export const retrainingOverdue = (createdAt: Date, now: Date) => retrainingDueAt(createdAt).getTime() < now.getTime();
