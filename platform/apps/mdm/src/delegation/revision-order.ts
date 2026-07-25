// 개정코드 순서 비교 — 순수 함수 (ADR-023 W-3 단조 검사). DB·NestJS 비의존.
// PLM 개정은 A→B→C 사전순이 관례지만 숫자 개정(1,2,10)도 허용한다.
// 반환. 요청이 적용본보다 나중이면 양수, 같으면 0, 과거면 음수. 적용본이 없으면 항상 1(신규 반영).
export function compareRevisionCode(requested: string, applied: string | null): number {
  if (!applied) return 1;
  const a = requested.trim().toUpperCase();
  const b = applied.trim().toUpperCase();
  if (a === b) return 0;
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na === nb ? 0 : na > nb ? 1 : -1;
  if (a.length !== b.length) return a.length > b.length ? 1 : -1;
  return a > b ? 1 : -1;
}
