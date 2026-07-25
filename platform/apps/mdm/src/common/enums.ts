// MDM 공용 코드값 — DDL의 varchar+check와 동일 집합. DTO 검증(@IsIn)과 서비스에서 공유한다.
export const ITEM_TYPES: string[] = ['PRODUCT', 'SEMI_PRODUCT', 'RAW_MATERIAL', 'COMPONENT', 'CONSUMABLE'];
export const MASTER_STATUS: string[] = ['DRAFT', 'ACTIVE', 'INACTIVE', 'OBSOLETE'];
export const PARTNER_ROLES: string[] = ['CUSTOMER', 'VENDOR'];

// 품목 유형 → 채번 TYPE 토큰 (code_rules 패턴 '{TYPE:2}-{SEQ:6}')
export const ITEM_TYPE_PREFIX: Record<string, string> = {
  PRODUCT: 'PD',
  SEMI_PRODUCT: 'SP',
  RAW_MATERIAL: 'RM',
  COMPONENT: 'CM',
  CONSUMABLE: 'CS',
};
