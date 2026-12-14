// P13 교육체계의 유효 이수 판정·만료일·직무분리·검사 차단 규칙을 순수 함수로 고정한다(DEC-QMS-WEB-039).
import { ConflictException, ForbiddenException, UnprocessableEntityException } from "@nestjs/common";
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
