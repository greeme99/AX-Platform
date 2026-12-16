// 통합 KPI 대시보드 계산 규칙(DEC-QMS-WEB-057-1). 기간 해석·비율 계산을 순수 함수로 둔다.
import { UnprocessableEntityException } from "@nestjs/common";

export const KPI_DEFAULT_DAYS = 30;
export const KPI_MAX_DAYS = 366;
const DAY = 86_400_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function day(value: string, field: string) {
  const d = DATE.test(value) ? new Date(`${value}T00:00:00.000Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new UnprocessableEntityException(`${field} must be a real YYYY-MM-DD date`);
  return d;
}
// 둘 다 없으면 오늘까지 30일. to는 포함(끝은 다음 날 0시, exclusive). 366일 초과·from>to는 422.
export function kpiRange(from: string | undefined, to: string | undefined, now: Date) {
  const toDay = to ? day(to, "to") : new Date(now.toISOString().slice(0, 10) + "T00:00:00.000Z");
  const fromDay = from ? day(from, "from") : new Date(toDay.getTime() - (KPI_DEFAULT_DAYS - 1) * DAY);
  if (fromDay > toDay) throw new UnprocessableEntityException("from must not be after to");
  if ((toDay.getTime() - fromDay.getTime()) / DAY + 1 > KPI_MAX_DAYS) throw new UnprocessableEntityException(`The range cannot exceed ${KPI_MAX_DAYS} days`);
  return { from: fromDay, end: new Date(toDay.getTime() + DAY), fromText: fromDay.toISOString().slice(0, 10), toText: toDay.toISOString().slice(0, 10) };
}
const ratio = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 1000 : null);
// 완료 Lot의 판정 분포. fpy=합격/완료(조건부 합격은 합격이 아님), rejectRate=불합격/완료.
export function lotKpi(counts: { PASS: number; FAIL: number; CONDITIONAL_ACCEPT: number; PENDING: number }) {
  const completed = counts.PASS + counts.FAIL + counts.CONDITIONAL_ACCEPT + counts.PENDING;
  return { completed, pass: counts.PASS, fail: counts.FAIL, conditional: counts.CONDITIONAL_ACCEPT, fpy: ratio(counts.PASS, completed), rejectRate: ratio(counts.FAIL, completed) };
}
// "YYYY-MM" 범위(품질비용은 월 단위).
export const monthOf = (d: Date) => d.toISOString().slice(0, 7);

// DEC-QMS-WEB-057-2. 추이: 기간을 주(월요일 시작, UTC)·월 구간으로 나눈다. 첫·끝 구간은 기간 경계로 자른다.
export const GRANULARITIES = ["WEEK", "MONTH"] as const;
export type Granularity = (typeof GRANULARITIES)[number];
export const TREND_ROW_LIMIT = 20_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
export function trendBuckets(from: Date, end: Date, g: Granularity) {
  const out: { start: Date; end: Date; label: string }[] = [];
  for (let cur = from; cur < end; ) {
    const next = g === "WEEK"
      ? new Date(cur.getTime() + (7 - ((cur.getUTCDay() + 6) % 7)) * DAY) // 다음 월요일
      : new Date(Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth() + 1, 1));
    const stop = next < end ? next : end;
    out.push({ start: cur, end: stop, label: g === "WEEK" ? iso(cur) : iso(cur).slice(0, 7) });
    cur = stop;
  }
  return out;
}
export const inRange = (d: Date, from: Date, end: Date) => d >= from && d < end;
// 증감 = 현재 - 직전(어느 한쪽이 null이면 null). 비율은 소수 3자리.
export const diff = (cur: number | null, prev: number | null) => (cur === null || prev === null ? null : Math.round((cur - prev) * 1000) / 1000);
