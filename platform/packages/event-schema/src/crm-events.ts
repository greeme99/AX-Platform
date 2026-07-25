// CRM 도메인 Event 스키마 (06 ADR-018). 발행 주체는 CRM(영업기회·고객접점·서비스요청·클레임 접수 SoR, 05 §3.2). 소비자는 ERP·QMS·EIS.
// 페이로드는 계약 등록용 최소 스키마다. 상세 필드는 CRM G1 도메인 설계에서 확장한다.
import type { DomainEventEnvelope } from "./index.js";

// ---------- Payload ----------

export interface LeadQualifiedPayload {
  leadId: string;
  companyCode: string;
  contactId?: string;
  source?: string;
  qualifiedAt: string; // RFC3339
}

export interface OpportunityWonPayload {
  opportunityId: string;
  companyCode: string;
  customerRef?: string; // ERP 고객 식별자 참조(원본은 ERP)
  amount: string; // Decimal 문자열
  currency: string;
  wonAt: string;
}

// ERP로 수주 전환을 요청한다. ERP는 처리 후 crm-handoff.completed로 회신한다.
export interface ErpHandoffRequestedPayload {
  handoffId: string;
  opportunityId: string;
  companyCode: string;
  customerRef?: string;
  requestedAt: string;
}

export interface InteractionRecordedPayload {
  interactionId: string;
  contactId: string;
  channel: string; // CALL, EMAIL, MEETING 등
  occurredAt: string;
}

export interface ServiceRequestPayload {
  serviceRequestId: string;
  contactId: string;
  companyCode: string;
  subject?: string;
  status: "OPENED" | "RESOLVED";
  occurredAt: string;
}

// 고객 클레임 접수·이관·종결. 품질 판정 원본은 QMS(05 §3.2).
export interface CustomerClaimPayload {
  claimId: string;
  contactId: string;
  companyCode: string;
  itemRef?: string; // MDM 품목 참조
  salesOrderRef?: string; // ERP 수주 참조
  status: "RECEIVED" | "REFERRED" | "CLOSED";
  referredTo?: "QMS";
  occurredAt: string;
}

// ---------- Event Types (Catalog 등록 명칭) ----------

export const CRM_EVENT_TYPES = {
  LEAD_QUALIFIED: "com.ax.crm.lead.qualified.v1",
  OPPORTUNITY_WON: "com.ax.crm.opportunity.won.v1",
  ERP_HANDOFF_REQUESTED: "com.ax.crm.erp-handoff.requested.v1",
  INTERACTION_RECORDED: "com.ax.crm.interaction.recorded.v1",
  SERVICE_REQUEST_OPENED: "com.ax.crm.service-request.opened.v1",
  SERVICE_REQUEST_RESOLVED: "com.ax.crm.service-request.resolved.v1",
  CUSTOMER_CLAIM_RECEIVED: "com.ax.crm.customer-claim.received.v1",
  CUSTOMER_CLAIM_REFERRED: "com.ax.crm.customer-claim.referred.v1",
  CUSTOMER_CLAIM_CLOSED: "com.ax.crm.customer-claim.closed.v1",
} as const;

export type CrmEventType = (typeof CRM_EVENT_TYPES)[keyof typeof CRM_EVENT_TYPES];

// ---------- Envelope 타입 ----------

export type LeadQualifiedEvent = DomainEventEnvelope<LeadQualifiedPayload> & {
  type: typeof CRM_EVENT_TYPES.LEAD_QUALIFIED;
};
export type OpportunityWonEvent = DomainEventEnvelope<OpportunityWonPayload> & {
  type: typeof CRM_EVENT_TYPES.OPPORTUNITY_WON;
};
export type ErpHandoffRequestedEvent = DomainEventEnvelope<ErpHandoffRequestedPayload> & {
  type: typeof CRM_EVENT_TYPES.ERP_HANDOFF_REQUESTED;
};
export type InteractionRecordedEvent = DomainEventEnvelope<InteractionRecordedPayload> & {
  type: typeof CRM_EVENT_TYPES.INTERACTION_RECORDED;
};
export type ServiceRequestOpenedEvent = DomainEventEnvelope<ServiceRequestPayload> & {
  type: typeof CRM_EVENT_TYPES.SERVICE_REQUEST_OPENED;
};
export type ServiceRequestResolvedEvent = DomainEventEnvelope<ServiceRequestPayload> & {
  type: typeof CRM_EVENT_TYPES.SERVICE_REQUEST_RESOLVED;
};
export type CustomerClaimReceivedEvent = DomainEventEnvelope<CustomerClaimPayload> & {
  type: typeof CRM_EVENT_TYPES.CUSTOMER_CLAIM_RECEIVED;
};
export type CustomerClaimReferredEvent = DomainEventEnvelope<CustomerClaimPayload> & {
  type: typeof CRM_EVENT_TYPES.CUSTOMER_CLAIM_REFERRED;
};
export type CustomerClaimClosedEvent = DomainEventEnvelope<CustomerClaimPayload> & {
  type: typeof CRM_EVENT_TYPES.CUSTOMER_CLAIM_CLOSED;
};

export type CrmEvent =
  | LeadQualifiedEvent
  | OpportunityWonEvent
  | ErpHandoffRequestedEvent
  | InteractionRecordedEvent
  | ServiceRequestOpenedEvent
  | ServiceRequestResolvedEvent
  | CustomerClaimReceivedEvent
  | CustomerClaimReferredEvent
  | CustomerClaimClosedEvent;
