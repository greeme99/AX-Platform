// 외부 DB 객체를 노출하지 않는 Outbound API 응답 타입이다.
import type { OutboundStatus } from "./shipment-instruction-policy";

export interface OutboundLineView {
  lineId: string;
  itemId: string;
  instructedQty: string;
  allocatedQty: string;
  pickedQty: string;
  issuedQty: string;
  uom: string;
  lotPolicy: string;
}

export interface OutboundOrderView {
  id: string;
  shipmentInstructionId: string;
  shipmentInstructionNo: string;
  version: number;
  warehouseCode: string;
  requestedShipAt: string;
  status: OutboundStatus;
  lines: OutboundLineView[];
}
