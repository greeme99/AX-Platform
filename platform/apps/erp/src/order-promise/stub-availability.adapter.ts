// 가용성 스텁 어댑터 — 요청 수량을 전량 약속한다. WMS·PP/MRP 가동 후 실제 ATP/CTP 어댑터로 교체(proposal §2.2).
import { Injectable } from '@nestjs/common';
import type { AvailabilityLine, AvailabilityPort, PromisedLine } from './availability.port';

@Injectable()
export class StubAvailabilityAdapter implements AvailabilityPort {
  async check(_warehouseCode: string, lines: AvailabilityLine[], requestedShipAt: string): Promise<PromisedLine[]> {
    return lines.map((l) => ({
      salesOrderLineId: l.salesOrderLineId,
      promisedQty: l.requestedQty,
      promisedShipAt: requestedShipAt,
    }));
  }
}
