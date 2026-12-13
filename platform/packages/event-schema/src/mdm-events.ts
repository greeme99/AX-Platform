// MDM 도메인 Event 스키마 정의 (07_MDM_모델설계서 §5.1). 발행 주체는 과도기 MDM, P3 이후 제품 계열은 PLM으로 교체(source만 변경).
import type { DomainEventEnvelope } from "./index.js";

// ---------- Payload ----------

export type ItemType =
  | "PRODUCT"
  | "SEMI_PRODUCT"
  | "RAW_MATERIAL"
  | "COMPONENT"
  | "CONSUMABLE";

export type MasterStatus = "DRAFT" | "ACTIVE" | "INACTIVE" | "OBSOLETE";

export interface ItemPayload {
  id: string; // UUID v7
  itemCode: string;
  itemName: string;
  itemNameEn?: string;
  itemType: ItemType;
  itemGroup?: string;
  baseUom: string;
  spec?: string;
  revision: string;
  drawingNo?: string;
  status: MasterStatus;
  companyCode: string;
  plantCode?: string;
}

export interface BomReleasedPayload {
  id: string; // BOM header UUID
  parentItemId: string;
  parentItemCode?: string; // 비즈니스 키 병행 전달 (ADR-025)
  bomType: "EBOM";
  version: string;
  effectiveFrom: string; // ISO date
  effectiveTo?: string;
  lines: Array<{
    sequence: number;
    componentItemId: string;
    componentItemCode?: string; // 비즈니스 키 병행 전달 (ADR-025)
    quantity: string; // Decimal 문자열 직렬화 (정밀도 보존)
    scrapRate: string;
  }>;
}

export type PartnerRole = "CUSTOMER" | "VENDOR";

export interface PartnerPayload {
  id: string;
  partnerCode: string;
  partnerName: string;
  bizRegNo?: string;
  countryCode: string;
  contact?: string;
  status: MasterStatus;
  companyCode: string;
  version?: number; // 단조 증가. 소비자(CRM 등)의 역순 이벤트 방어용 sourceVersion
  roles: Array<{
    role: PartnerRole;
    paymentTerm?: string;
    currency?: string;
    isActive: boolean;
  }>;
}

// 조직 마스터(회사·사업장). SSOT=MDM (MASTER_DATA_STANDARD v1 결정 1).
export interface OrgPayload {
  entity: "COMPANY" | "PLANT";
  companyCode: string;
  plantCode?: string; // entity=PLANT일 때만
  name: string;
  countryCode?: string; // COMPANY
  currency?: string; // COMPANY
  status: MasterStatus;
  version: number; // 단조 증가. 소비자 역순 방어용
}

// ---------- Event Types (Catalog 등록 명칭) ----------

export const MDM_EVENT_TYPES = {
  ITEM_CREATED: "com.ax.mdm.item.created.v1",
  ITEM_UPDATED: "com.ax.mdm.item.updated.v1",
  ITEM_DEACTIVATED: "com.ax.mdm.item.deactivated.v1",
  BOM_RELEASED: "com.ax.mdm.bom.released.v1",
  PARTNER_CREATED: "com.ax.mdm.partner.created.v1",
  PARTNER_UPDATED: "com.ax.mdm.partner.updated.v1",
  ORG_UPDATED: "com.ax.mdm.org.updated.v1",
} as const;

export type MdmEventType = (typeof MDM_EVENT_TYPES)[keyof typeof MDM_EVENT_TYPES];

// ---------- Envelope 타입 ----------

export type ItemCreatedEvent = DomainEventEnvelope<ItemPayload> & {
  type: typeof MDM_EVENT_TYPES.ITEM_CREATED;
};
export type ItemUpdatedEvent = DomainEventEnvelope<ItemPayload> & {
  type: typeof MDM_EVENT_TYPES.ITEM_UPDATED;
};
export type ItemDeactivatedEvent = DomainEventEnvelope<Pick<ItemPayload, "id" | "itemCode" | "status">> & {
  type: typeof MDM_EVENT_TYPES.ITEM_DEACTIVATED;
};
export type BomReleasedEvent = DomainEventEnvelope<BomReleasedPayload> & {
  type: typeof MDM_EVENT_TYPES.BOM_RELEASED;
};
export type PartnerCreatedEvent = DomainEventEnvelope<PartnerPayload> & {
  type: typeof MDM_EVENT_TYPES.PARTNER_CREATED;
};
export type PartnerUpdatedEvent = DomainEventEnvelope<PartnerPayload> & {
  type: typeof MDM_EVENT_TYPES.PARTNER_UPDATED;
};

export type OrgUpdatedEvent = DomainEventEnvelope<OrgPayload> & {
  type: typeof MDM_EVENT_TYPES.ORG_UPDATED;
};

export type MdmEvent =
  | ItemCreatedEvent
  | ItemUpdatedEvent
  | ItemDeactivatedEvent
  | BomReleasedEvent
  | PartnerCreatedEvent
  | PartnerUpdatedEvent
  | OrgUpdatedEvent;
