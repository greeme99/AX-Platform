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
