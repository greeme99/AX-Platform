// QMS 도메인 Event 스키마 (06 ADR-019). 발행 주체는 QMS(검사기준·검사·판정·부적합·처분·CAPA SoR, 05 §3.2).
// QMS는 판정·처분을 결정하고 실행은 MES·WMS·ERP가 수행한다(책임 분리). 페이로드는 계약 등록용 최소 스키마 — 상세는 QMS G1에서 확장.
import type { DomainEventEnvelope } from "./index.js";

// ---------- Payload ----------

export interface InspectionSpecificationPayload {
  specificationId: string;
  itemId: string; // MDM 품목 참조
  version: string;
  companyCode: string;
  activatedAt: string; // RFC3339
}

export interface InspectionCompletedPayload {
  inspectionLotId: string;
  itemId: string;
  specificationId: string;
  result: "PASS" | "FAIL";
  inspectedQty: string; // Decimal 문자열
  defectQty: string;
  completedAt: string;
}

export interface NonconformancePayload {
  nonconformanceId: string;
  itemId: string;
  sourceRef?: string; // 검사 Lot·생산실적·입고 등 근거 참조
  severity: "LOW" | "MEDIUM" | "HIGH";
  raisedAt: string;
}

// 처분 결정 — QMS가 결정하고 WMS·MES·ERP가 실행한다.
export interface DispositionDecidedPayload {
  dispositionId: string;
  nonconformanceId: string;
  decision: "USE_AS_IS" | "REWORK" | "SCRAP" | "RETURN_TO_SUPPLIER";
  targetDomain: "WMS" | "MES" | "ERP";
  decidedBy: string;
  decidedAt: string;
}

export interface CapaPayload {
  capaId: string;
  nonconformanceId?: string;
  status: "OPENED" | "COMPLETED";
  effectivenessVerified?: boolean;
  occurredAt: string;
}

// 품질 Hold·Release 요청 — WMS가 재고 상태로 실행한다(06 ADR-016).
export interface QualityHoldPayload {
  requestId: string;
  itemId: string;
  lotNo?: string;
  warehouseCode?: string;
  reason?: string;
  requestedAt: string;
}

// 고객 클레임 처리 상태 회신 — CRM이 소비해 클레임 상태를 갱신한다(ADR-018 연계).
export interface CustomerClaimStatusPayload {
  claimId: string; // CRM 클레임 식별자
  nonconformanceId?: string;
  capaId?: string;
  status: "ACCEPTED" | "INVESTIGATING" | "RESOLVED" | "REJECTED";
  changedAt: string;
}

// ---------- Event Types (Catalog 등록 명칭) ----------

export const QMS_EVENT_TYPES = {
  INSPECTION_SPECIFICATION_ACTIVATED: "com.ax.qms.inspection-specification.activated.v1",
  INSPECTION_SPECIFICATION_WITHDRAWN: "com.ax.qms.inspection-specification.withdrawn.v1",
  INSPECTION_COMPLETED: "com.ax.qms.inspection.completed.v1",
  NONCONFORMANCE_RAISED: "com.ax.qms.nonconformance.raised.v1",
  DISPOSITION_DECIDED: "com.ax.qms.disposition.decided.v1",
  CAPA_OPENED: "com.ax.qms.capa.opened.v1",
  CAPA_COMPLETED: "com.ax.qms.capa.completed.v1",
  QUALITY_HOLD_REQUESTED: "com.ax.qms.quality-hold.requested.v1",
  QUALITY_RELEASE_REQUESTED: "com.ax.qms.quality-release.requested.v1",
  CUSTOMER_CLAIM_STATUS_CHANGED: "com.ax.qms.customer-claim.status-changed.v1",
} as const;

export type QmsEventType = (typeof QMS_EVENT_TYPES)[keyof typeof QMS_EVENT_TYPES];

// ---------- Envelope 타입 ----------

export type InspectionSpecificationActivatedEvent = DomainEventEnvelope<InspectionSpecificationPayload> & {
  type: typeof QMS_EVENT_TYPES.INSPECTION_SPECIFICATION_ACTIVATED;
};
export type InspectionCompletedEvent = DomainEventEnvelope<InspectionCompletedPayload> & {
  type: typeof QMS_EVENT_TYPES.INSPECTION_COMPLETED;
};
export type NonconformanceRaisedEvent = DomainEventEnvelope<NonconformancePayload> & {
  type: typeof QMS_EVENT_TYPES.NONCONFORMANCE_RAISED;
};
export type DispositionDecidedEvent = DomainEventEnvelope<DispositionDecidedPayload> & {
  type: typeof QMS_EVENT_TYPES.DISPOSITION_DECIDED;
};
export type CapaOpenedEvent = DomainEventEnvelope<CapaPayload> & {
  type: typeof QMS_EVENT_TYPES.CAPA_OPENED;
};
export type CapaCompletedEvent = DomainEventEnvelope<CapaPayload> & {
  type: typeof QMS_EVENT_TYPES.CAPA_COMPLETED;
};
export type QualityHoldRequestedEvent = DomainEventEnvelope<QualityHoldPayload> & {
  type: typeof QMS_EVENT_TYPES.QUALITY_HOLD_REQUESTED;
};
export type QualityReleaseRequestedEvent = DomainEventEnvelope<QualityHoldPayload> & {
  type: typeof QMS_EVENT_TYPES.QUALITY_RELEASE_REQUESTED;
};
export type CustomerClaimStatusChangedEvent = DomainEventEnvelope<CustomerClaimStatusPayload> & {
  type: typeof QMS_EVENT_TYPES.CUSTOMER_CLAIM_STATUS_CHANGED;
};

export type QmsEvent =
  | InspectionSpecificationActivatedEvent
  | InspectionCompletedEvent
  | NonconformanceRaisedEvent
  | DispositionDecidedEvent
  | CapaOpenedEvent
  | CapaCompletedEvent
  | QualityHoldRequestedEvent
  | QualityReleaseRequestedEvent
  | CustomerClaimStatusChangedEvent;
