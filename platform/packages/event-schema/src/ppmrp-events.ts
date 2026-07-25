// PP/MRP 도메인 Event 스키마 (06 ADR-010·ADR-012·ADR-014). 발행 주체는 PP/MRP(실행 계획 SoR — MPS·MRP 결과·일정). 소비자는 MES(생산지시)·구매(ERP)·SCM.
// 실행 계획 버킷은 주/일. 페이로드 상세는 P1 수렴·P2 계획체인 설계에서 확정한다.
import type { DomainEventEnvelope } from "./index.js";

// ---------- Payload ----------

// MPS 갱신. SCM 공급계획(주 버킷 확정분) 입력으로 산출된 주 생산계획(ADR-012).
export interface MpsUpdatedPayload {
  mpsId: string;
  itemId: string; // mdm 품목 참조
  periodWeek: string; // ISO week(예: 2026-W32)
  quantity: string; // Decimal 문자열
  updatedAt: string; // RFC3339
}

// MRP 총소요·순소요 전개 결과. 재고 순소요는 WMS 스냅샷 소비 기반(ADR-011).
export interface MrpResultCalculatedPayload {
  runId: string;
  itemId: string;
  periodWeek: string;
  grossRequirement: string;
  netRequirement: string;
  plannedOrderQty: string;
  calculatedAt: string;
}

// 일별계획 발행. 라인(=작업장, MES WorkCenter 매핑) 단위 CAPA 배분 결과.
export interface DailyPlanPublishedPayload {
  planId: string;
  lineId: string; // MES WorkCenter와 code 매핑(ADR-009)
  itemId: string;
  planDate: string; // ISO date
  quantity: string;
  publishedAt: string;
}

// ---------- Event Types (Catalog 등록 명칭) ----------

export const PPMRP_EVENT_TYPES = {
  MPS_UPDATED: "com.ax.ppmrp.mps.updated.v1",
  MRP_RESULT_CALCULATED: "com.ax.ppmrp.mrp-result.calculated.v1",
  DAILY_PLAN_PUBLISHED: "com.ax.ppmrp.daily-plan.published.v1",
} as const;

export type PpmrpEventType = (typeof PPMRP_EVENT_TYPES)[keyof typeof PPMRP_EVENT_TYPES];

// ---------- Envelope 타입 ----------

export type MpsUpdatedEvent = DomainEventEnvelope<MpsUpdatedPayload> & {
  type: typeof PPMRP_EVENT_TYPES.MPS_UPDATED;
};
export type MrpResultCalculatedEvent = DomainEventEnvelope<MrpResultCalculatedPayload> & {
  type: typeof PPMRP_EVENT_TYPES.MRP_RESULT_CALCULATED;
};
export type DailyPlanPublishedEvent = DomainEventEnvelope<DailyPlanPublishedPayload> & {
  type: typeof PPMRP_EVENT_TYPES.DAILY_PLAN_PUBLISHED;
};

export type PpmrpEvent =
  | MpsUpdatedEvent
  | MrpResultCalculatedEvent
  | DailyPlanPublishedEvent;
