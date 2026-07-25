// CRM 상태전이와 Handoff·SLA·AI 불변식을 순수 정책으로 검증한다.
export const LEAD_TRANSITIONS: Record<string, string[]> = {
  NEW: ["QUALIFYING", "DISQUALIFIED"], QUALIFYING: ["QUALIFIED", "DISQUALIFIED"], QUALIFIED: ["CONVERTED"], CONVERTED: [], DISQUALIFIED: [],
};
export const OPPORTUNITY_TRANSITIONS: Record<string, string[]> = {
  OPEN: ["DISCOVERY", "LOST"], DISCOVERY: ["PROPOSAL", "LOST"], PROPOSAL: ["NEGOTIATION", "LOST"], NEGOTIATION: ["WON", "LOST"], WON: [], LOST: [],
};
export const SERVICE_TRANSITIONS: Record<string, string[]> = {
  NEW: ["TRIAGED"], TRIAGED: ["IN_PROGRESS"], IN_PROGRESS: ["WAITING_CUSTOMER", "RESOLVED"], WAITING_CUSTOMER: ["IN_PROGRESS", "RESOLVED"], RESOLVED: ["CLOSED"], CLOSED: [],
};
export const CLAIM_TRANSITIONS: Record<string, string[]> = {
  RECEIVED: ["TRIAGED", "REFERRED_TO_QMS"], TRIAGED: ["REFERRED_TO_QMS"], REFERRED_TO_QMS: ["RESPONSE_READY"], RESPONSE_READY: ["CLOSED"], CLOSED: [],
};

export function canTransition(table: Record<string, string[]>, from: string, to: string) { return table[from]?.includes(to) ?? false; }
export function slaHours(priority: string) {
  return ({ LOW: [24, 120], NORMAL: [8, 72], HIGH: [4, 24], CRITICAL: [1, 8] } as Record<string, [number, number]>)[priority];
}
export function assertHandoff(stage: string, erpCustomerId?: string | null, status?: string) {
  if (stage !== "WON") return "Opportunity must be WON before ERP handoff";
  if (!erpCustomerId) return "ERP Customer ID is required before handoff";
  if (status && status !== "NOT_REQUESTED" && status !== "REJECTED") return "Handoff is already active or completed";
  return undefined;
}
export function insightDecisionStatus(current: string, next: string) { return current === "PROPOSED" && ["ACCEPTED", "REJECTED"].includes(next); }
