// ERP 출하지시 이행 출고가 Order-to-Cash 루프와 상관되도록 중앙 GoodsIssuePayload를 생성한다.
import type { GoodsIssuePayload } from "@ax/event-schema";
import { Injectable } from "@nestjs/common";

export interface ShipmentGoodsIssueInput {
  id: string;
  itemId: string;
  locationCode: string;
  quantity: string;
  uom: string;
  shipmentInstructionNo: string;
  sourceLineId: string;
  occurredAt: string;
}

@Injectable()
export class GoodsIssueEventFactory {
  fromShipmentInstruction(input: ShipmentGoodsIssueInput): GoodsIssuePayload {
    return {
      id: input.id,
      itemId: input.itemId,
      locationCode: input.locationCode,
      quantity: input.quantity,
      uom: input.uom,
      refDoc: input.shipmentInstructionNo,
      refType: "SHIPMENT_INSTRUCTION",
      refId: input.sourceLineId,
      occurredAt: input.occurredAt,
    };
  }
}
