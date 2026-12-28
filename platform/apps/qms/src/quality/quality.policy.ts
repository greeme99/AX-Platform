// QMS 상태전이, 자동 판정과 직무분리 불변식을 순수 함수로 고정한다.
import { ConflictException, ForbiddenException, UnprocessableEntityException } from "@nestjs/common";
export interface Characteristic { code: string; required: boolean; valueType: "NUMERIC" | "TEXT" | "BOOLEAN"; lowerSpecLimit?: string; upperSpecLimit?: string; allowedValues?: string[]; gaugeRequired?: boolean; }
export interface MeasurementValue { characteristicCode: string; numericValue?: string; textValue?: string; booleanValue?: boolean; correctsMeasurementId?: string; }

export function assertTransition(current: string, expected: string) {
  if (current !== expected) throw new ConflictException(`Expected ${expected} but found ${current}`);
}
export function assertDifferentActor(actorId: string, previousActorId: string | null | undefined, action: string) {
  if (previousActorId === actorId) throw new ForbiddenException(`Self ${action} is forbidden`);
}
export function isNonconforming(characteristic: Characteristic, value: MeasurementValue) {
  if (characteristic.valueType === "NUMERIC") {
    const numeric = Number(value.numericValue);
    if (!Number.isFinite(numeric)) return true;
    if (characteristic.lowerSpecLimit !== undefined && numeric < Number(characteristic.lowerSpecLimit)) return true;
    if (characteristic.upperSpecLimit !== undefined && numeric > Number(characteristic.upperSpecLimit)) return true;
  }
  if (characteristic.valueType === "TEXT" && characteristic.allowedValues && !characteristic.allowedValues.includes(value.textValue ?? "")) return true;
  if (characteristic.valueType === "BOOLEAN" && value.booleanValue !== true) return true;
  return false;
}
export function decideInspection(characteristics: Characteristic[], measurements: MeasurementValue[]) {
  const latest = new Map<string, MeasurementValue>();
  for (const value of measurements) latest.set(value.characteristicCode, value);
  if (characteristics.some((item) => item.required && !latest.has(item.code))) throw new UnprocessableEntityException("Required measurements are missing");
  for (const characteristic of characteristics) {
    const value = latest.get(characteristic.code);
    if (value && isNonconforming(characteristic, value)) return "FAIL" as const;
  }
  return "PASS" as const;
}
// 샘플링 판정용 부적합 수. 정정된 원기록을 뺀 모든 측정에서 규격 이탈 건수를 센다(100항목당 부적합수 해석, DEC-QMS-WEB-025).
export function countNonconforming(characteristics: Characteristic[], measurements: (MeasurementValue & { id: string })[]) {
  const corrected = new Set(measurements.map((m) => m.correctsMeasurementId).filter(Boolean));
  const byCode = new Map(characteristics.map((c) => [c.code, c]));
  return measurements.filter((m) => !corrected.has(m.id) && byCode.has(m.characteristicCode) && isNonconforming(byCode.get(m.characteristicCode)!, m)).length;
}
// 규격 하한은 상한보다 작아야 한다.
export function assertLimits(item: { code: string; valueType?: string; lowerSpecLimit?: string; upperSpecLimit?: string; gaugeRequired?: boolean }) {
  // 계측기 필수는 계량(수치) 특성에만 의미가 있다(DEC-QMS-WEB-019).
  if (item.gaugeRequired && item.valueType !== "NUMERIC") throw new UnprocessableEntityException(`Characteristic ${item.code}: gaugeRequired applies to NUMERIC characteristics only`);
  if (item.lowerSpecLimit !== undefined && item.upperSpecLimit !== undefined && Number(item.lowerSpecLimit) >= Number(item.upperSpecLimit)) throw new UnprocessableEntityException(`Characteristic ${item.code}: lowerSpecLimit must be below upperSpecLimit`);
}
export function assertCapaReady(capa: { rootCause?: string | null; effectivenessCriteria?: string | null }, actionCount: number) {
  if (!capa.rootCause || !capa.effectivenessCriteria || actionCount < 1) throw new UnprocessableEntityException("Root cause, effectiveness criteria and at least one action are required");
}
