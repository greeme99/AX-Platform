// SCM 도메인 Event 스키마 (06 ADR-012·ADR-013·ADR-014). 발행 주체는 SCM(합의·집계 계획 SoR — 수요예측·S&OP·공급계획). 소비자는 PP/MRP·ERP.
// 계획 버킷은 월/주(집계). 페이로드 상세는 P2 SCM 도메인 설계에서 확정한다.
import type { DomainEventEnvelope } from "./index.js";

// ---------- 공통 ----------

// 집계 계획 버킷 단위 (ADR-012 — SCM은 MONTH/WEEK).
export type PlanBucket = "MONTH" | "WEEK";

// ---------- Payload ----------

// 수요예측 발행.
export interface DemandForecastPayload {
  forecastId: string;
  itemId: string; // mdm 품목 참조
  bucketType: PlanBucket;
  periodStart: string; // ISO date(버킷 시작일)
  quantity: string; // Decimal 문자열
  version: string;
  publishedAt: string; // RFC3339
}

// 공급계획 발행. 주 버킷 확정분이 PP/MRP MPS 입력 핸드오프(ADR-012).
export interface SupplyPlanPayload {
  planId: string;
  itemId: string;
  bucketType: PlanBucket;
  periodStart: string;
  quantity: string;
  version: string;
  publishedAt: string;
}

// S&OP 합의 승인.
export interface SopApprovedPayload {
  sopId: string;
  cycle: string; // 계획 사이클 식별(예: 2026-08)
  approvedBy: string;
  approvedAt: string;
}

// 자재 수급 리스크 플래그(파생 — purchase-control, ADR-013).
export interface SupplyRiskFlaggedPayload {
  itemId: string;
  riskType: string; // 예: SHORTAGE, LEAD_TIME_SLIP
  severity: "LOW" | "MEDIUM" | "HIGH";
  detail?: string;
  flaggedAt: string;
}

// ---------- Event Types (Catalog 등록 명칭) ----------

export const SCM_EVENT_TYPES = {
  DEMAND_FORECAST_PUBLISHED: "com.ax.scm.demand-forecast.published.v1",
  SUPPLY_PLAN_PUBLISHED: "com.ax.scm.supply-plan.published.v1",
  SOP_APPROVED: "com.ax.scm.sop.approved.v1",
  SUPPLY_RISK_FLAGGED: "com.ax.scm.supply-risk.flagged.v1",
} as const;

export type ScmEventType = (typeof SCM_EVENT_TYPES)[keyof typeof SCM_EVENT_TYPES];

// ---------- Envelope 타입 ----------

export type DemandForecastPublishedEvent = DomainEventEnvelope<DemandForecastPayload> & {
  type: typeof SCM_EVENT_TYPES.DEMAND_FORECAST_PUBLISHED;
};
export type SupplyPlanPublishedEvent = DomainEventEnvelope<SupplyPlanPayload> & {
  type: typeof SCM_EVENT_TYPES.SUPPLY_PLAN_PUBLISHED;
};
export type SopApprovedEvent = DomainEventEnvelope<SopApprovedPayload> & {
  type: typeof SCM_EVENT_TYPES.SOP_APPROVED;
};
export type SupplyRiskFlaggedEvent = DomainEventEnvelope<SupplyRiskFlaggedPayload> & {
  type: typeof SCM_EVENT_TYPES.SUPPLY_RISK_FLAGGED;
};

export type ScmEvent =
  | DemandForecastPublishedEvent
  | SupplyPlanPublishedEvent
  | SopApprovedEvent
  | SupplyRiskFlaggedEvent;
