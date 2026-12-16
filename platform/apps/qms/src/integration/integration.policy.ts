// MES·ERP 수신 이벤트 정규화(DEC-QMS-WEB-058-1). 봉투(source·eventType·externalId·occurredAt·payload)를 QMS 입력으로 바꾸는 순수 함수.
import { createHash } from "node:crypto";
import { UnprocessableEntityException } from "@nestjs/common";

export const INBOUND_SOURCES = ["MES", "ERP"] as const;
export const INBOUND_EVENT_TYPES = ["LOT_RECEIVED", "DEFECT_REPORTED"] as const;
export const INBOUND_STATUSES = ["RECEIVED", "PROCESSED", "FAILED"] as const;
export const EXTERNAL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
// 이벤트별로 처리하는 역할(수신 계정의 권한으로 QMS 기록을 만든다).
export const EVENT_ROLE: Record<string, string> = { LOT_RECEIVED: "qms:inspector", DEFECT_REPORTED: "qms:engineer" };
export const MAX_FUTURE_MS = 5 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE = /^[A-Z0-9][A-Z0-9_-]{0,63}$/;
const WC = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ref = (source: string, referenceType: string, referenceId: string) => ({ sourceSystem: source, referenceType, referenceId });

const bad = (m: string): never => { throw new UnprocessableEntityException(`payload: ${m}`); };
const str = (p: Record<string, unknown>, k: string, max: number, required = false): string | undefined => {
  const v = p[k];
  if (v === undefined || v === null || v === "") return required ? bad(`${k} is required`) : undefined;
  if (typeof v !== "string" || v.length > max) return bad(`${k} must be a string up to ${max} chars`);
  return v;
};

// 키 순서가 달라도 같은 해시가 되도록 정렬해 직렬화한다(재전송 판별).
export function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}
export const payloadHash = (eventType: string, occurredAt: string, payload: unknown) =>
  createHash("sha256").update(stable({ eventType, occurredAt: new Date(occurredAt).toISOString(), payload })).digest("hex");

export type NormalizedInbound =
  | { kind: "LOT"; dto: { inspectionType: string; productId: string; lotNo: string; quantity: string; supplierCode?: string; workCenter?: string; supplierStatusAcknowledged: false; sourceReference: ReturnType<typeof ref> } }
  | { kind: "NCR"; dto: { sourceType: "PROCESS"; severity: string; description: string; inspectionLotId?: string; defectCodes?: string[]; affectedReference: ReturnType<typeof ref> } };

export function normalizeInbound(source: string, eventType: string, externalId: string, payload: Record<string, unknown>): NormalizedInbound {
  if (eventType === "LOT_RECEIVED") {
    const productId = str(payload, "productId", 36, true)!; if (!UUID.test(productId)) bad("productId must be a UUID");
    const lotNo = str(payload, "lotNo", 64, true)!;
    const q = payload.quantity;
    const quantity = typeof q === "number" ? String(q) : typeof q === "string" ? q : bad("quantity is required");
    if (!/^[1-9]\d{0,8}$/.test(quantity)) bad("quantity must be a positive integer");
    const inspectionType = str(payload, "inspectionType", 16) ?? "INCOMING";
    if (!["INCOMING", "IN_PROCESS", "FINAL", "OUTGOING"].includes(inspectionType)) bad("inspectionType must be INCOMING, IN_PROCESS, FINAL or OUTGOING");
    const supplierCode = str(payload, "supplierCode", 64); if (supplierCode && !WC.test(supplierCode)) bad("supplierCode format is invalid");
    const workCenter = str(payload, "workCenter", 64); if (workCenter && !WC.test(workCenter)) bad("workCenter format is invalid");
    return { kind: "LOT", dto: { inspectionType, productId, lotNo, quantity, supplierCode, workCenter, supplierStatusAcknowledged: false, sourceReference: ref(source, "LOT_RECEIVED", externalId) } };
  }
  if (eventType === "DEFECT_REPORTED") {
    const severity = str(payload, "severity", 8, true)!; if (!["MINOR", "MAJOR", "CRITICAL"].includes(severity)) bad("severity must be MINOR, MAJOR or CRITICAL");
    const description = str(payload, "description", 2000, true)!;
    const inspectionLotId = str(payload, "inspectionLotId", 36); if (inspectionLotId && !UUID.test(inspectionLotId)) bad("inspectionLotId must be a UUID");
    const codes = payload.defectCodes;
    if (codes !== undefined && (!Array.isArray(codes) || codes.length > 10 || codes.some((c) => typeof c !== "string" || !CODE.test(c)))) bad("defectCodes must be up to 10 codes like A-1");
    return { kind: "NCR", dto: { sourceType: "PROCESS", severity, description, inspectionLotId, defectCodes: codes as string[] | undefined, affectedReference: ref(source, str(payload, "referenceType", 128) ?? "DEFECT_REPORTED", str(payload, "referenceId", 128) ?? externalId) } };
  }
  return bad(`unsupported eventType ${eventType}`);
}
