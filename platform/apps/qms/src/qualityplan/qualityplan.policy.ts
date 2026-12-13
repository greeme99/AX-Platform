// P8 양산 전 품질계획(PFMEA·관리계획·초도품 검사)의 AP 산정과 승인·제출 불변식을 순수 함수로 고정한다(DEC-QMS-WEB-034).
import { UnprocessableEntityException } from "@nestjs/common";
import { type Characteristic, isNonconforming, type MeasurementValue } from "../quality/quality.policy";

export const PHASES = ["PROTOTYPE", "PRE_LAUNCH", "PRODUCTION"] as const;
export const FAI_REASONS = ["NEW_PART", "DESIGN_CHANGE", "PROCESS_CHANGE", "SUPPLIER_CHANGE"] as const;
export type Ap = "H" | "M" | "L";

// AIAG-VDA FMEA Handbook(2019) PFMEA 조치우선순위(AP) 표, 라이선스 원문과 대조 필요.
// 행은 심각도 구간(S9-10, S7-8, S4-6, S2-3, S1), 열은 발생도 구간(O8-10, O6-7, O4-5, O2-3, O1), 문자열 위치는 검출도 구간(D7-10, D5-6, D2-4, D1).
const AP_TABLE: string[][] = [
  ["HHHH", "HHHH", "HHHM", "HMLL", "LLLL"],
  ["HHHH", "HHHM", "HMMM", "MMLL", "LLLL"],
  ["HHMM", "MMML", "MLLL", "LLLL", "LLLL"],
  ["MMLL", "LLLL", "LLLL", "LLLL", "LLLL"],
  ["LLLL", "LLLL", "LLLL", "LLLL", "LLLL"],
];
const sBand = (s: number) => (s >= 9 ? 0 : s >= 7 ? 1 : s >= 4 ? 2 : s >= 2 ? 3 : 4);
const oBand = (o: number) => (o >= 8 ? 0 : o >= 6 ? 1 : o >= 4 ? 2 : o >= 2 ? 3 : 4);
const dBand = (d: number) => (d >= 7 ? 0 : d >= 5 ? 1 : d >= 2 ? 2 : 3);

export function actionPriority(s: number, o: number, d: number): Ap {
  for (const v of [s, o, d]) if (!Number.isInteger(v) || v < 1 || v > 10) throw new RangeError("S, O, D must be integers 1..10");
  return AP_TABLE[sBand(s)][oBand(o)][dBand(d)] as Ap;
}

interface PfmeaRow { rowId: string; severity: number; occurrence: number; detection: number; recommendedAction?: string; ap?: Ap }
export function assertUnique(values: string[], label: string) {
  const dup = values.filter((v, i) => values.indexOf(v) !== i);
  if (dup.length) throw new UnprocessableEntityException(`Duplicate ${label}: ${[...new Set(dup)].join(", ")}`);
}
// 입력 행의 ap를 서버 산정값으로 채운다. rowId 중복은 422.
export function withAp<T extends PfmeaRow>(items: T[]): (T & { ap: Ap })[] {
  assertUnique(items.map((i) => i.rowId), "rowId");
  return items.map((i) => ({ ...i, ap: actionPriority(i.severity, i.occurrence, i.detection) }));
}
// AP=H 행은 권고조치가 있어야 승인된다.
export function assertPfmeaApprovable(items: PfmeaRow[]) {
  const rows = items.filter((i) => actionPriority(i.severity, i.occurrence, i.detection) === "H" && !i.recommendedAction?.trim()).map((i) => i.rowId);
  if (rows.length) throw new UnprocessableEntityException(`AP=H rows need recommendedAction: ${rows.join(", ")}`);
}
// 관리계획의 모든 특성 코드는 같은 제품 ACTIVE 검사기준의 특성에 있어야 한다.
export function assertControlPlanCovered(codes: string[], specCodes: Set<string>) {
  const missing = codes.filter((c) => !specCodes.has(c));
  if (missing.length) throw new UnprocessableEntityException(`Characteristics not in an ACTIVE inspection specification of the product: ${missing.join(", ")}`);
}
// 입력 값 종류가 특성 유형과 맞아야 한다(맞지 않으면 판정이 무의미).
export function assertValueFits(c: Characteristic, v: MeasurementValue) {
  const present = [v.numericValue, v.textValue, v.booleanValue].filter((x) => x !== undefined).length;
  const fits = c.valueType === "NUMERIC" ? v.numericValue !== undefined : c.valueType === "TEXT" ? v.textValue !== undefined : v.booleanValue !== undefined;
  if (present !== 1 || !fits) throw new UnprocessableEntityException(`Characteristic ${c.code} needs exactly one ${c.valueType} value`);
}
export const judge = (c: Characteristic, v: MeasurementValue): "PASS" | "FAIL" => (isNonconforming(c, v) ? "FAIL" : "PASS");
// 제출은 전 특성이 측정되어야 한다.
export function assertAllMeasured(codes: string[], measured: Set<string>) {
  const missing = codes.filter((c) => !measured.has(c));
  if (missing.length) throw new UnprocessableEntityException(`Characteristics not measured: ${missing.join(", ")}`);
}
// 승인은 전 특성 합격일 때만.
export function assertAllPass(results: { characteristicCode: string; result: string }[]) {
  const failed = results.filter((r) => r.result !== "PASS").map((r) => r.characteristicCode);
  if (failed.length) throw new UnprocessableEntityException(`Failed characteristics cannot be approved: ${failed.join(", ")}`);
}
