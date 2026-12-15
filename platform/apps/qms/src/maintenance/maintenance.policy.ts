// 설비 보전(DEC-QMS-WEB-053) 설비 마스터 규칙. 순수 함수: DB·외부 호출 없음.
import { ConflictException, UnprocessableEntityException } from "@nestjs/common";

export const ASSET_STATUSES = ["RUNNING", "STOPPED", "RETIRED"] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];
// assetNo는 이후 작업지시·고장 번호의 일부가 된다.
export const ASSET_NO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

const NEXT: Record<AssetStatus, AssetStatus[]> = { RUNNING: ["STOPPED", "RETIRED"], STOPPED: ["RUNNING", "RETIRED"], RETIRED: [] };

// 상태 전이: 가동↔정지, 둘 다 폐기 가능, 폐기는 되돌릴 수 없다. 정지·폐기는 사유 필수.
export function assertStatusChange(from: string, to: AssetStatus, reason?: string) {
  if (!NEXT[from as AssetStatus]?.includes(to)) throw new ConflictException(`Asset cannot move from ${from} to ${to}`);
  if ((to === "STOPPED" || to === "RETIRED") && !reason) throw new UnprocessableEntityException(`${to} needs a reason`);
}

// 설치일은 실제 날짜(YYYY-MM-DD), 오늘 이전.
export function assertInstalledOn(value: string, now: Date): Date {
  const d = new Date(value);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new UnprocessableEntityException("installedOn is not a valid date");
  if (d.getTime() > now.getTime()) throw new UnprocessableEntityException("installedOn cannot be in the future");
  return d;
}

// ---- 2단계: 예방보전(PM) 계획·작업지시.
export const PLAN_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export const ORDER_STATUSES = ["OPEN", "IN_PROGRESS", "DONE", "CANCELLED"] as const;
export const ORDER_RESULTS = ["OK", "NG"] as const;
export const INTERVAL_MAX_DAYS = 3650;
const DAY = 86_400_000;

function validDate(value: string, name: string): Date {
  const d = new Date(value);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new UnprocessableEntityException(`${name} is not a valid date`);
  return d;
}
// 첫 예정일: 실제 날짜, 과거 30일 ~ 미래 3년.
export function assertFirstDue(value: string, now: Date): Date {
  const d = validDate(value, "firstDueOn");
  if (d.getTime() < now.getTime() - 30 * DAY || d.getTime() > now.getTime() + 3 * 366 * DAY) throw new UnprocessableEntityException("firstDueOn must be within the past 30 days and the next three years");
  return d;
}
// 실시일: 실제 날짜, 미래 불가, 366일 이내.
export function assertDoneOn(value: string, now: Date): Date {
  const d = validDate(value, "doneOn");
  if (d.getTime() > now.getTime()) throw new UnprocessableEntityException("doneOn cannot be in the future");
  if (d.getTime() < now.getTime() - 366 * DAY) throw new UnprocessableEntityException("doneOn cannot be more than a year ago");
  return d;
}
// 다음 예정일 = 실시일 + 주기.
export const nextDueAfter = (doneOn: Date, intervalDays: number) => new Date(doneOn.getTime() + intervalDays * DAY);
export const orderNoFor = (assetNo: string, seq: number) => `${assetNo}-PM${String(seq).padStart(2, "0")}`;

// ---- 3단계: 고장(사후) 보전.
export const BREAKDOWN_STATUSES = ["REPORTED", "IN_REPAIR", "REPAIRED", "VERIFIED", "CANCELLED"] as const;
// 발생 시각: 실제 시각, 미래 불가, 366일 이내.
export function assertOccurredAt(value: string, now: Date): Date {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new UnprocessableEntityException("occurredAt is not a valid time");
  if (d.getTime() > now.getTime()) throw new UnprocessableEntityException("occurredAt cannot be in the future");
  if (d.getTime() < now.getTime() - 366 * DAY) throw new UnprocessableEntityException("occurredAt cannot be more than a year ago");
  return d;
}
export const downtimeMinutes = (from: Date, to: Date) => Math.max(0, Math.round((to.getTime() - from.getTime()) / 60_000));
export const breakdownNoFor = (assetNo: string, seq: number) => `${assetNo}-BD${String(seq).padStart(2, "0")}`;

// ---- 4단계: KPI(MTBF·MTTR·가동률).
export const KPI_DEFAULT_DAYS = 90;
export const KPI_MAX_DAYS = 366;
// 기간: from~to(양끝 포함, YYYY-MM-DD). 생략 시 to=오늘, from=to-89일. to가 미래면 지금으로 자른다.
export function kpiPeriod(from: string | undefined, to: string | undefined, now: Date): { start: Date; end: Date } {
  const toDay = to ? validDate(to, "to") : new Date(now.toISOString().slice(0, 10));
  const end = new Date(Math.min(toDay.getTime() + DAY, now.getTime()));
  const start = from ? validDate(from, "from") : new Date(toDay.getTime() - (KPI_DEFAULT_DAYS - 1) * DAY);
  if (start.getTime() >= end.getTime()) throw new UnprocessableEntityException("from must be before to");
  if (end.getTime() - start.getTime() > KPI_MAX_DAYS * DAY) throw new UnprocessableEntityException(`The period cannot exceed ${KPI_MAX_DAYS} days`);
  return { start, end };
}
// failures = 설비를 세운 검증 완료 고장 수. 가동시간 = 기간 - 다운타임.
// ponytail: 고장은 발생 시각이 기간에 드는 것만 센다(걸친 다운타임은 발생 쪽에 귀속), 업그레이드 경로: 기간 경계 안분.
export function computeKpi(periodMinutes: number, failures: number, downtimeMinutes: number) {
  const downtime = Math.min(Math.max(downtimeMinutes, 0), periodMinutes);
  const uptime = periodMinutes - downtime;
  return {
    periodMinutes, failures, downtimeMinutes: downtime,
    availabilityPct: periodMinutes > 0 ? Math.round((uptime / periodMinutes) * 10_000) / 100 : null,
    mtbfMinutes: failures > 0 ? Math.round(uptime / failures) : null,
    mttrMinutes: failures > 0 ? Math.round(downtime / failures) : null,
  };
}
