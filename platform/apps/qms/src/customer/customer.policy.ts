// 고객 마스터·SLA 규칙(DEC-QMS-WEB-050-1). 순수 함수: DB·외부 호출 없음.
// SLA는 심각도별 일수: 초기 응답 ≤ 봉쇄 ≤ 8D 최종보고. ponytail: 영업일·휴일 달력 없이 달력일, 달력은 O4 이후.
import { UnprocessableEntityException } from "@nestjs/common";

export const SLA_SEVERITIES = ["MINOR", "MAJOR", "CRITICAL"] as const;
export type SlaDays = { respondDays: number; containDays: number; reportDays: number };
export type Sla = Record<(typeof SLA_SEVERITIES)[number], SlaDays>;
export const MAX_SLA_DAYS = 365;

export const DEFAULT_SLA: Sla = {
  MINOR: { respondDays: 3, containDays: 7, reportDays: 30 },
  MAJOR: { respondDays: 2, containDays: 5, reportDays: 20 },
  CRITICAL: { respondDays: 1, containDays: 2, reportDays: 10 },
};

// 입력 SLA를 검증하고 허용 필드만 복사해 돌려준다. 심각도 3종 모두 필요하다.
export function parseSla(input: unknown): Sla {
  if (!input || typeof input !== "object") throw new UnprocessableEntityException("sla is required");
  const out = {} as Sla;
  for (const sev of SLA_SEVERITIES) {
    const v = (input as Record<string, unknown>)[sev] as Partial<SlaDays> | undefined;
    if (!v || typeof v !== "object") throw new UnprocessableEntityException(`sla.${sev} is required`);
    const { respondDays: r, containDays: c, reportDays: p } = v;
    for (const n of [r, c, p]) if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > MAX_SLA_DAYS) throw new UnprocessableEntityException(`sla.${sev}: days must be integers 1..${MAX_SLA_DAYS}`);
    if (!((r as number) <= (c as number) && (c as number) <= (p as number))) throw new UnprocessableEntityException(`sla.${sev}: respond <= contain <= report is required`);
    out[sev] = { respondDays: r as number, containDays: c as number, reportDays: p as number };
  }
  return out;
}

// 불만 접수 시각 기준 기한(다음 단계에서 쓴다). 달력일 가산.
export function slaDue(receivedAt: Date, days: number): Date {
  return new Date(receivedAt.getTime() + days * 86400000);
}
