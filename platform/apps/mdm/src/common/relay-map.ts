// MDM_RELAY_MAP 환경변수를 멀티 타깃 Fan-Out 라우팅 테이블로 파싱한다(ADR-025).
export interface RelayTarget {
  target: string;
  url: string;
}

export type RelayMap = Record<string, RelayTarget[]>;

/**
 * MDM_RELAY_MAP(또는 EVENT_RELAY_MAP) JSON 문자열을 정규화된 멀티 타깃 맵으로 변환한다.
 * - 표준 형식: { "com.ax.mdm.item.created.v1": [{ "target": "wms", "url": "http://..." }] }
 * - 레거시 형식: { "com.ax.mdm.item.created.v1": "http://..." } -> [{ target: "default", url }]
 */
export function parseRelayMap(raw: string | undefined): RelayMap {
  if (!raw || !raw.trim()) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }

  const result: RelayMap = {};
  for (const [eventType, value] of Object.entries(parsed as Record<string, unknown>)) {
    const type = eventType.trim();
    if (!type) continue;
    const normalized = normalizeEntry(value);
    if (normalized.length > 0) {
      result[type] = normalized;
    }
  }
  return result;
}

function normalizeEntry(value: unknown): RelayTarget[] {
  if (typeof value === 'string') {
    const url = value.trim();
    return url ? [{ target: 'default', url }] : [];
  }
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set<string>();
  const targets: RelayTarget[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const target = typeof rec.target === 'string' ? rec.target.trim() : '';
    const url = typeof rec.url === 'string' ? rec.url.trim() : '';
    if (!target || !url || seen.has(target)) continue;
    seen.add(target);
    targets.push({ target, url });
  }
  return targets;
}
