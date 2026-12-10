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

// 인증서 만료 상태(DEC-QMS-WEB-049-2). 만료일 당일까지 유효, 임박 기준 90일.
export const CERT_STANDARDS = ["ISO9001", "IATF16949", "ISO14001", "ISO45001", "OTHER"] as const;
export const CERT_WARN_DAYS = 90;
export type CertState = "VALID" | "EXPIRING" | "EXPIRED";
export function certState(expiresOn: Date, now: Date): CertState {
  const day = (d: Date) => Math.floor(d.getTime() / 86400000);
  const left = day(expiresOn) - day(now);
  return left < 0 ? "EXPIRED" : left <= CERT_WARN_DAYS ? "EXPIRING" : "VALID";
}

// 공지 상태는 저장하지 않고 시각으로 계산한다(DEC-QMS-WEB-049-5).
export const noticeState = (r: { expiresAt: Date | null; withdrawnAt: Date | null }, now = new Date()) => (r.withdrawnAt ? "WITHDRAWN" : r.expiresAt && r.expiresAt <= now ? "EXPIRED" : "ACTIVE");
