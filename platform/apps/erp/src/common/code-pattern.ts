// 채번 패턴 렌더링 — 순수 함수 (07 §4, code_rules). DB·NestJS 비의존이라 단위 테스트가 가능하다.
// 토큰. {TYPE:n} = typeToken을 n자리로(대문자·초과분 절단·부족분 'X' 채움), {SEQ:n} = 시퀀스 0채움 n자리.
export function renderCodePattern(pattern: string, seq: bigint | number, typeToken?: string): string {
  const seqStr = (typeof seq === 'bigint' ? seq : BigInt(seq)).toString();
  return pattern.replace(/\{(TYPE|SEQ):(\d+)\}/g, (_m: string, kind: string, widthStr: string): string => {
    const width = Number(widthStr);
    if (kind === 'TYPE') {
      return (typeToken ?? '').toUpperCase().slice(0, width).padEnd(width, 'X');
    }
    return seqStr.padStart(width, '0');
  });
}
