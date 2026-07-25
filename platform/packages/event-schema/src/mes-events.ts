// MES 도메인 Event 스키마 (06 ADR-010·ADR-014, 09 MES PoC WP4). 발행 주체는 MES(생산실적 SoR). 소비자는 PP/MRP(계획-실적 롤업)·ERP.
// 페이로드는 MES ProductionResult + WorkOrder 문맥. 상세 확장은 MES 도메인 설계에서.
import type { DomainEventEnvelope } from "./index.js";

// ---------- Payload ----------

// 생산실적 등록. PP/MRP는 workOrderId·itemId로 계획에 귀속해 달성률을 롤업한다(ADR-010).
export interface ProductionResultPayload {
  id: string;
  workOrderId: string;
  operationId: string;
  itemId: string; // WO 품목 — mdm 매핑 대상
  // 공정 자원. PP/MRP가 ProductionLine.mesWorkCenterCode로 계획 라인에 귀속한다(06 ADR-009).
  // v0.7.0 추가 — 이 값이 없으면 PP/MRP가 실적을 계획 라인에 붙일 수 없다.
  workCenterCode: string;
  machineCode?: string;
  goodQty: string; // 양품, Decimal 문자열 직렬화
  defectQty: string; // 불량, Decimal 문자열
  defectCode?: string;
  operatorId?: string;
  reportedAt: string; // RFC3339
}

// ---------- Event Types (Catalog 등록 명칭) ----------

export const MES_EVENT_TYPES = {
  PRODUCTION_RESULT_RECORDED: "com.ax.mes.production-result.recorded.v1",
} as const;

export type MesEventType = (typeof MES_EVENT_TYPES)[keyof typeof MES_EVENT_TYPES];

// ---------- Envelope 타입 ----------

export type ProductionResultRecordedEvent = DomainEventEnvelope<ProductionResultPayload> & {
  type: typeof MES_EVENT_TYPES.PRODUCTION_RESULT_RECORDED;
};

export type MesEvent = ProductionResultRecordedEvent;
