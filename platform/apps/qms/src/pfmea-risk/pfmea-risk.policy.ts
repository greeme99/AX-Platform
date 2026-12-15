import { UnprocessableEntityException } from "@nestjs/common";
// PFMEA 위험 판정(DEC-QMS-WEB-054). 기존 AP(H/M/L)와 별개로 RPN 임계값 + 심각도 우선 규칙을 둔다.
export const SEVERITY_CRITICAL = 9;
export const RPN_DEFAULT_THRESHOLD = 100;
export const RPN_MAX_THRESHOLD = 1000;
export type RiskReason = "SEVERITY" | "RPN";

export const rpnOf = (severity: number, occurrence: number, detection: number) => severity * occurrence * detection;
// 심각도 9 이상이면 RPN과 무관하게 조치 필수(안전 우선), 아니면 RPN이 임계값 이상일 때.
export function riskReason(severity: number, rpn: number, threshold: number): RiskReason | null {
  if (severity >= SEVERITY_CRITICAL) return "SEVERITY";
  return rpn >= threshold ? "RPN" : null;
}
// ponytail: 임계값은 요청 파라미터(기본 100), 업그레이드 경로: 회사별 설정 테이블.

export const ACTION_STATUSES = ["OPEN", "DONE", "CANCELLED"] as const;
const DAY = 86_400_000;
// 기한: 실제 날짜, 오늘 이후 3년 이내.
export function assertActionDue(value: string, now: Date): Date {
  const d = new Date(value);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new UnprocessableEntityException("dueDate is not a valid date");
  const today = new Date(now.toISOString().slice(0, 10));
  if (d.getTime() < today.getTime()) throw new UnprocessableEntityException("dueDate cannot be in the past");
  if (d.getTime() > today.getTime() + 3 * 366 * DAY) throw new UnprocessableEntityException("dueDate must be within three years");
  return d;
}

// ---- 3단계: 불량·NCR 피드백.
export const FEEDBACK_DEFAULT_DAYS = 90;
export const FEEDBACK_MAX_DAYS = 366;
export const REVIEW_DEFAULT_MIN_COUNT = 3;
export const linkKeyOf = (rowId: string, defectCode?: string, ncrId?: string) => `${rowId}|${defectCode ?? ""}|${ncrId ?? ""}`;
// 연결된 불량 코드·NCR이 기간 안에 minCount건 이상이면 발생도(O) 재검토를 제안한다.
export const reviewSuggested = (observedNcrCount: number, minCount: number) => observedNcrCount >= minCount;
// ponytail: 제안만 하고 O 점수는 바꾸지 않는다, 업그레이드 경로: 건수 구간별 권장 O 표.
