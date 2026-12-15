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
