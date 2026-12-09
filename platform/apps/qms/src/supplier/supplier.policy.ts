// 협력사 ASL 상태 정책(DEC-QMS-WEB-049). 순수 함수: DB·외부 호출 없음.
export const SUPPLIER_STATUSES = ["CANDIDATE", "APPROVED", "CONDITIONAL", "HOLD", "TERMINATED"] as const;
export type SupplierStatus = (typeof SUPPLIER_STATUSES)[number];
// 보류·해지 협력사의 수입검사 Lot은 명시 확인이 있어야 만든다.
export const BLOCKING_STATUSES: readonly string[] = ["HOLD", "TERMINATED"];

// 후보로 되돌릴 수 없고, 같은 상태로의 요청은 의미가 없다. 문제가 없으면 null.
export function assertStatusChange(from: string, to: string): string | null {
  if (from === to) return "Supplier is already in that status";
  if (to === "CANDIDATE") return "A supplier cannot return to CANDIDATE";
  return null;
}
