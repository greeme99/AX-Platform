// WMS 도메인 Event 스키마 (06 ADR-011·ADR-014). 발행 주체는 WMS(실물 재고·로케이션·입출고 SoR). 소비자는 ERP(회계재고)·SCM·MES·PP/MRP.
// 페이로드 상세는 P2 WMS 도메인 설계에서 확정한다(현재는 계약 등록용 최소 스키마).
import type { DomainEventEnvelope } from "./index.js";

// ---------- Payload ----------

// 입고 등록. mdm 품목(mdm_item_id)과 로케이션 기준.
export interface GoodsReceiptPayload {
  id: string; // 입고 트랜잭션 UUID
  itemId: string; // mdm 품목 참조
  locationCode: string;
  quantity: string; // Decimal 문자열 직렬화(정밀도 보존)
  uom: string;
  refDoc?: string; // 입고 근거 문서(발주·반품 등)
  occurredAt: string; // RFC3339
}

// 출고 등록. refType/refId로 출고 근거(ERP 출하지시 라인)를 상관시켜 ERP가 이행잔량을 갱신한다(Order-to-Cash).
export interface GoodsIssuePayload {
  id: string;
  itemId: string;
  locationCode: string;
  quantity: string;
  uom: string;
  refDoc?: string; // 출고 근거 문서 번호(출하지시 등)
  refType?: 'SHIPMENT_INSTRUCTION';
  refId?: string; // shipmentInstructionLineId — ERP 상관관계 키
  occurredAt: string;
}

// 재고 조정. PP/MRP 순소요·ERP 회계재고가 스냅샷으로 소비.
export interface StockAdjustedPayload {
  itemId: string;
  locationCode: string;
  qtyBefore: string;
  qtyAfter: string;
  delta: string;
  reason: string; // 실사·조정 사유
  occurredAt: string;
}

// 창고 마스터 동기화(ADR-016·025). ERP(:4020/:8000)와 PP/MRP가 WMS Warehouse를 참조 동기화한다.
export interface WarehouseSyncedPayload {
  id: string;
  companyCode: string;
  warehouseCode: string;
  warehouseName: string;
  status: string;
  locations?: Array<{
    code: string;
    type: string;
    status: string;
  }>;
  syncedAt: string; // RFC3339
}

// ---------- Event Types (Catalog 등록 명칭) ----------

export const WMS_EVENT_TYPES = {
  GOODS_RECEIPT_RECORDED: "com.ax.wms.goods-receipt.recorded.v1",
  GOODS_ISSUE_RECORDED: "com.ax.wms.goods-issue.recorded.v1",
  STOCK_ADJUSTED: "com.ax.wms.stock.adjusted.v1",
  WAREHOUSE_SYNCED: "com.ax.wms.warehouse.synced.v1",
} as const;

export type WmsEventType = (typeof WMS_EVENT_TYPES)[keyof typeof WMS_EVENT_TYPES];

// ---------- Envelope 타입 ----------

export type GoodsReceiptRecordedEvent = DomainEventEnvelope<GoodsReceiptPayload> & {
  type: typeof WMS_EVENT_TYPES.GOODS_RECEIPT_RECORDED;
};
export type GoodsIssueRecordedEvent = DomainEventEnvelope<GoodsIssuePayload> & {
  type: typeof WMS_EVENT_TYPES.GOODS_ISSUE_RECORDED;
};
export type StockAdjustedEvent = DomainEventEnvelope<StockAdjustedPayload> & {
  type: typeof WMS_EVENT_TYPES.STOCK_ADJUSTED;
};
export type WarehouseSyncedEvent = DomainEventEnvelope<WarehouseSyncedPayload> & {
  type: typeof WMS_EVENT_TYPES.WAREHOUSE_SYNCED;
};

export type WmsEvent =
  | GoodsReceiptRecordedEvent
  | GoodsIssueRecordedEvent
  | StockAdjustedEvent
  | WarehouseSyncedEvent;
