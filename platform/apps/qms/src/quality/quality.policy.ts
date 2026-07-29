// QMS 상태전이, 자동 판정과 직무분리 불변식을 순수 함수로 고정한다.
import { ForbiddenException } from "@nestjs/common";
export interface Characteristic { code: string; required: boolean; valueType: "NUMERIC" | "TEXT" | "BOOLEAN"; lowerSpecLimit?: string; upperSpecLimit?: string; allowedValues?: string[]; }
export interface MeasurementValue { characteristicCode: string; numericValue?: string; textValue?: string; booleanValue?: boolean; correctsMeasurementId?: string; }

export function assertTransition(current: string, expected: string) {
  if (current !== expected) throw new Error(`Expected ${expected} but found ${current}`);
}
export function assertDifferentActor(actorId: string, previousActorId: string | null | undefined, action: string) {
  if (previousActorId === actorId) throw new ForbiddenException(`Self ${action} is forbidden`);
}
export function decideInspection(characteristics: Characteristic[], measurements: MeasurementValue[]) {
  const latest = new Map<string, MeasurementValue>();
  for (const value of measurements) latest.set(value.characteristicCode, value);
  if (characteristics.some((item) => item.required && !latest.has(item.code))) throw new Error("Required measurements are missing");
  for (const characteristic of characteristics) {
    const value = latest.get(characteristic.code);
    if (!value) continue;
    if (characteristic.valueType === "NUMERIC") {
      const numeric = Number(value.numericValue);
      if (!Number.isFinite(numeric)) return "FAIL" as const;
      if (characteristic.lowerSpecLimit !== undefined && numeric < Number(characteristic.lowerSpecLimit)) return "FAIL" as const;
      if (characteristic.upperSpecLimit !== undefined && numeric > Number(characteristic.upperSpecLimit)) return "FAIL" as const;
    }
    if (characteristic.valueType === "TEXT" && characteristic.allowedValues && !characteristic.allowedValues.includes(value.textValue ?? "")) return "FAIL" as const;
    if (characteristic.valueType === "BOOLEAN" && value.booleanValue !== true) return "FAIL" as const;
  }
  return "PASS" as const;
}
export function assertCapaReady(capa: { rootCause?: string | null; effectivenessCriteria?: string | null }, actionCount: number) {
  if (!capa.rootCause || !capa.effectivenessCriteria || actionCount < 1) throw new Error("Root cause, effectiveness criteria and at least one action are required");
}
