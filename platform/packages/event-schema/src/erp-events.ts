// ERP 도메인 Event 스키마 (06 ADR-013·014·015·016). 발행 주체는 ERP(거래처·원장·주문관리 SoR). 소비자는 WMS(출하지시)·SCM(구매관제)·EIS.
// 주문관리는 AX-OMS 취소로 ERP가 흡수(ADR-015). 페이로드 상세는 ERP Core 벌티컬 진행에 따라 확장한다.
import type { DomainEventEnvelope } from "./index.js";

// ---------- 공통 라인 ----------

export interface OrderLine {
  lineId: string;
  itemId: string; // MDM 품목 참조
  quantity: string; // Decimal 문자열
  uom: string;
  unitPrice?: string; // Decimal 문자열
}

// ---------- Payload ----------

// 수주 확정/취소. Order-to-Cash 진입.
export interface SalesOrderPayload {
  id: string;
  orderNo: string;
  customerId: string;
  companyCode: string;
  currency: string;
  status: "CONFIRMED" | "CANCELLED";
  orderedAt: string; // RFC3339
  lines: OrderLine[];
}

// 출하지시 발행. WMS가 구독해 OutboundOrder 실행 Projection 생성 (ADR-016, WMS 계약 yaml 정합).
export interface ShipmentInstructionPayload {
  shipmentInstructionId: string;
  shipmentInstructionNo: string;
  version: number;
  companyCode: string;
  warehouseCode: string; // 원천 WMS Warehouse (ADR-016)
  salesOrderId: string;
  requestedShipAt: string; // RFC3339
  lines: Array<{
    lineId: string;
    salesOrderLineId: string;
    itemId: string;
    quantity: string;
    uom: string;
    lotPolicy?: "NONE" | "FIFO" | "FEFO";
  }>;
}

// 출하지시 취소.
export interface ShipmentInstructionCancelledPayload {
  shipmentInstructionId: string;
  version: number;
  reason?: string;
}

// 고객 마스터 갱신 (ERP 소유, ADR-007). CRM이 소비해 Customer 360 Projection을 갱신한다(ADR-018).
export interface CustomerUpdatedPayload {
  id: string;
  erpCustomerId?: string; // AX-CRM Projection 상관키(id와 동일)
  customerCode: string;
  customerName: string;
  companyCode: string;
  currency: string;
  creditLimit: string; // Decimal 문자열
  status: string;
  version?: number; // 역순 이벤트 방어용 단조 증가 버전(source_version)
  updatedAt: string; // RFC3339
}

// CRM 수주 전환 요청(erp-handoff.requested)에 대한 ERP 회신 (ADR-018).
export interface CrmHandoffCompletedPayload {
  handoffId: string;
  correlationId?: string; // AX-CRM external_handoffs.correlation_id
  opportunityId: string;
  companyCode?: string;
  salesOrderId?: string;
  externalId?: string; // AX-CRM external_handoffs.external_id (salesOrderId와 동일)
  status?: "ACCEPTED" | "REJECTED"; // AX-CRM HandoffStatus 정본
  result: "CONVERTED" | "REJECTED";
  reason?: string;
  completedAt: string;
}

// 매출 세금계산서/청구 발행 (FI). WMS 출고완료 근거로 생성된 Billing Due를 집계해 발행한다(proposal §2.5).
export interface InvoicePayload {
  id: string;
  invoiceNo: string;
  salesOrderId: string;
  customerId: string;
  companyCode: string;
  currency: string;
  totalAmount: string; // Decimal 문자열
  issuedAt: string; // RFC3339
  lines: Array<{
    lineId: string;
    salesOrderLineId: string;
    itemId: string;
    quantity: string;
    amount: string;
  }>;
}

// 구매발주 발행/변경. SCM purchase-control이 구독 (ADR-013).
export interface PurchaseOrderPayload {
  id: string;
  poNo: string;
  vendorId: string; // 거래처(공급사) 참조
  companyCode: string;
  status: "ISSUED" | "CHANGED";
  orderedAt: string;
  lines: OrderLine[];
}

// ---------- Event Types (Catalog 등록 명칭) ----------

export const ERP_EVENT_TYPES = {
  SALES_ORDER_CONFIRMED: "com.ax.erp.sales-order.confirmed.v1",
  SALES_ORDER_CANCELLED: "com.ax.erp.sales-order.cancelled.v1",
  SHIPMENT_INSTRUCTION_ISSUED: "com.ax.erp.shipment-instruction.issued.v1",
  SHIPMENT_INSTRUCTION_CANCELLED: "com.ax.erp.shipment-instruction.cancelled.v1",
  PURCHASE_ORDER_ISSUED: "com.ax.erp.purchase-order.issued.v1",
  PURCHASE_ORDER_CHANGED: "com.ax.erp.purchase-order.changed.v1",
  INVOICE_ISSUED: "com.ax.erp.invoice.issued.v1",
  CUSTOMER_UPDATED: "com.ax.erp.customer.updated.v1",
  CRM_HANDOFF_COMPLETED: "com.ax.erp.crm-handoff.completed.v1",
} as const;

export type ErpEventType = (typeof ERP_EVENT_TYPES)[keyof typeof ERP_EVENT_TYPES];

// ---------- Envelope 타입 ----------

export type SalesOrderConfirmedEvent = DomainEventEnvelope<SalesOrderPayload> & {
  type: typeof ERP_EVENT_TYPES.SALES_ORDER_CONFIRMED;
};
export type SalesOrderCancelledEvent = DomainEventEnvelope<SalesOrderPayload> & {
  type: typeof ERP_EVENT_TYPES.SALES_ORDER_CANCELLED;
};
export type ShipmentInstructionIssuedEvent = DomainEventEnvelope<ShipmentInstructionPayload> & {
  type: typeof ERP_EVENT_TYPES.SHIPMENT_INSTRUCTION_ISSUED;
};
export type ShipmentInstructionCancelledEvent = DomainEventEnvelope<ShipmentInstructionCancelledPayload> & {
  type: typeof ERP_EVENT_TYPES.SHIPMENT_INSTRUCTION_CANCELLED;
};
export type PurchaseOrderIssuedEvent = DomainEventEnvelope<PurchaseOrderPayload> & {
  type: typeof ERP_EVENT_TYPES.PURCHASE_ORDER_ISSUED;
};
export type PurchaseOrderChangedEvent = DomainEventEnvelope<PurchaseOrderPayload> & {
  type: typeof ERP_EVENT_TYPES.PURCHASE_ORDER_CHANGED;
};
export type InvoiceIssuedEvent = DomainEventEnvelope<InvoicePayload> & {
  type: typeof ERP_EVENT_TYPES.INVOICE_ISSUED;
};
export type CustomerUpdatedEvent = DomainEventEnvelope<CustomerUpdatedPayload> & {
  type: typeof ERP_EVENT_TYPES.CUSTOMER_UPDATED;
};
export type CrmHandoffCompletedEvent = DomainEventEnvelope<CrmHandoffCompletedPayload> & {
  type: typeof ERP_EVENT_TYPES.CRM_HANDOFF_COMPLETED;
};

export type ErpEvent =
  | SalesOrderConfirmedEvent
  | SalesOrderCancelledEvent
  | ShipmentInstructionIssuedEvent
  | ShipmentInstructionCancelledEvent
  | PurchaseOrderIssuedEvent
  | PurchaseOrderChangedEvent
  | InvoiceIssuedEvent
  | CustomerUpdatedEvent
  | CrmHandoffCompletedEvent;
