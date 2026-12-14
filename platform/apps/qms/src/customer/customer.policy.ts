// 고객 마스터·SLA 규칙(DEC-QMS-WEB-050-1). 순수 함수: DB·외부 호출 없음.
// SLA는 심각도별 일수: 초기 응답 ≤ 봉쇄 ≤ 8D 최종보고. ponytail: 영업일·휴일 달력 없이 달력일, 달력은 O4 이후.
import { ConflictException, ForbiddenException, UnprocessableEntityException } from "@nestjs/common";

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

// 고객용 8D 요약(DEC-QMS-WEB-050-3). 내부 비용·귀책은 이 구조에 필드가 없어 실을 수 없다.
export type CustomerSummary = { problem: string; containment: string; rootCause: string; correctiveAction: string; preparedBy: string; preparedAt: string };
export const SUMMARY_FIELDS = ["problem", "containment", "rootCause", "correctiveAction"] as const;

// 공개 조건: 요약이 있고, 공개 승인자는 작성자와 달라야 하며(직무분리), 이미 공개된 불만은 다시 공개할 수 없다.
export function assertDisclosable(summary: CustomerSummary | null, disclosedAt: Date | null, actorId: string): CustomerSummary {
  if (disclosedAt) throw new ConflictException("Complaint is already disclosed to the customer");
  if (!summary) throw new UnprocessableEntityException("A customer summary must be saved before disclosure");
  if (summary.preparedBy === actorId) throw new ForbiddenException("The preparer of the customer summary cannot disclose it");
  return summary;
}

// 종결 확인(DEC-QMS-WEB-050-5). 거부이거나 만족도 2 이하면 재오픈이며, 이때는 사유(comment)가 필수다.
export const REOPEN_MAX_SATISFACTION = 2;
export const REOPEN_FROM_STAGE = ["D4", "D5", "D6", "D7", "D8"] as const; // 재조사: 근본 원인부터 다시
export function decideConfirmation(decision: "ACCEPT" | "REJECT", satisfaction: number, comment: string | undefined): { reopen: boolean } {
  const reopen = decision === "REJECT" || satisfaction <= REOPEN_MAX_SATISFACTION;
  if (reopen && !comment?.trim()) throw new UnprocessableEntityException("A comment is required when rejecting or rating the closure low");
  return { reopen };
}

// SLA 알림 계산(DEC-QMS-WEB-050-6). 완료 기준: 응답=D0 완료, 봉쇄=D3 완료, 보고=종결. 완료된 마일스톤은 알리지 않는다.
// 기한 24시간 전부터 DUE_SOON, 기한이 지나면 OVERDUE.
export const SLA_SOON_MS = 86_400_000;
export type SlaMilestone = "RESPOND" | "CONTAIN" | "REPORT";
export function slaMilestones(c: { receivedAt: Date; severity: (typeof SLA_SEVERITIES)[number]; stages: Record<string, unknown>; closed: boolean }, sla: Sla, now: Date): { milestone: SlaMilestone; state: "DUE_SOON" | "OVERDUE"; dueAt: Date }[] {
  const d = sla[c.severity];
  const list: [SlaMilestone, boolean, number][] = [["RESPOND", "D0" in c.stages, d.respondDays], ["CONTAIN", "D3" in c.stages, d.containDays], ["REPORT", c.closed, d.reportDays]];
  type Alert = { milestone: SlaMilestone; state: "DUE_SOON" | "OVERDUE"; dueAt: Date };
  return list.flatMap(([milestone, done, days]): Alert[] => {
    if (done) return [];
    const dueAt = slaDue(c.receivedAt, days);
    const left = dueAt.getTime() - now.getTime();
    return left <= 0 ? [{ milestone, state: "OVERDUE" as const, dueAt }] : left <= SLA_SOON_MS ? [{ milestone, state: "DUE_SOON" as const, dueAt }] : [];
  });
}
