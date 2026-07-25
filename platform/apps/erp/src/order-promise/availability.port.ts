// 납기약속 Port (order-promise) — 확정 전 가용성(ATP/CTP)을 조회한다. 실제 구현은 WMS 재고 Snapshot + PP/MRP 생산가능으로 어댑터 교체(proposal §2.2).
export const AVAILABILITY_PORT = 'AVAILABILITY_PORT';

export interface AvailabilityLine {
  salesOrderLineId: string;
  itemId: string;
  requestedQty: string; // Decimal 문자열
}

export interface PromisedLine {
  salesOrderLineId: string;
  promisedQty: string; // 약속 수량(≤ 요청). 부족분은 Back Order.
  promisedShipAt: string; // RFC3339
}

export interface AvailabilityPort {
  check(warehouseCode: string, lines: AvailabilityLine[], requestedShipAt: string): Promise<PromisedLine[]>;
}
