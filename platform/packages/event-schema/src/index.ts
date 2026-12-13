// CloudEvents 1.0 기반 전사 Event Catalog·스키마 패키지 진입점 (ADR-005). Event Owner와 버전을 중앙관리한다.
export const EVENT_SCHEMA_VERSION = "0.9.0";
export interface DomainEventEnvelope<T> {
  specversion: "1.0";
  id: string;
  source: string;      // 발행 도메인 URI (예: /domains/mes)
  type: string;        // 예: com.ax.mes.production-result.recorded.v1
  time: string;        // RFC3339
  datacontenttype: "application/json";
  data: T;
}

// 도메인 토큰 표준 (06 ADR-014, EA Board 2026-07-18). Event type의 {domain} 자리에 이 10종만 허용한다.
// `oms`는 06 ADR-015로 Deprecated — AX-OMS 취소, 수주·출하지시는 ERP가 소유. 향후 OMS 독립 분리 시 재등록.
export const DOMAIN_TOKENS = [
  "mes", "mdm", "erp", "plm", "qms", "crm", "eis", "ppmrp", "scm", "wms", "hrp",
] as const;
export type DomainToken = (typeof DOMAIN_TOKENS)[number];

export * from "./mdm-events.js";
export * from "./mes-events.js";
export * from "./wms-events.js";
export * from "./scm-events.js";
export * from "./ppmrp-events.js";
export * from "./erp-events.js";
export * from "./crm-events.js";
export * from "./qms-events.js";
export * from "./plm-events.js";
export * from "./hrp-events.js";
