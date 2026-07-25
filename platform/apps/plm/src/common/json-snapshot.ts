// Prisma 결과를 감사로그에 안전하게 저장할 JSON Snapshot으로 변환한다.
export function jsonSnapshot(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}
