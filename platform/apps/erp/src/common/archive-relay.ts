// Event Archive 전달기 (ADR-024, 문서 26 §5·§8-3). PLM 선례(a7a1535)와 동일 계약.
//
// ⚠ P-B9. 아카이브는 소비자가 아니다.
//   - 업무 전달(publishedAt)과 완전히 독립이다. 아카이브 실패가 업무 전달을 막지 않는다.
//   - archivedAt은 "보관 여부"일 뿐 소비 실적이 아니며 부채 해소 근거로 쓰지 않는다.
//   - 업무 대상 전달 여부와 무관하게 모든 이벤트를 보관한다(publishedAt 조건 없음).
//
// 인증. svc-event-archive 서비스계정의 client_credentials 토큰을 쓴다(문서 27 §5 역할 확산 금지).
//   ARCHIVE_URL 미설정 시 비활성 — 경고 1회만 남기고 조용히 건너뛴다. 운영에서는 기동 실패시킨다.
import { Logger } from '@nestjs/common';

export interface ArchivableEvent {
  id: string;
  payload: unknown;
}

interface TokenCache {
  value: string;
  expiresAt: number;
}

export class ArchiveRelay {
  private readonly logger = new Logger(ArchiveRelay.name);
  private readonly url = process.env.ARCHIVE_URL;
  private readonly tokenUrl = process.env.ARCHIVE_TOKEN_URL;
  private readonly clientId = process.env.ARCHIVE_CLIENT_ID;
  private readonly clientSecret = process.env.ARCHIVE_CLIENT_SECRET;
  private warnedDisabled = false;
  private token?: TokenCache;

  constructor(private readonly source: string) {
    if (process.env.NODE_ENV === 'production' && !this.url) {
      throw new Error('ARCHIVE_URL is required in production');
    }
  }

  get enabled(): boolean {
    return Boolean(this.url && this.tokenUrl && this.clientId && this.clientSecret);
  }

  /** 보관을 시도한다. 성공하면 true — 호출자가 archivedAt을 마킹한다. 실패해도 예외를 던지지 않는다. */
  async archive(event: ArchivableEvent): Promise<boolean> {
    if (!this.enabled) {
      if (!this.warnedDisabled) {
        this.logger.warn('Event Archive 릴레이 비활성 — ARCHIVE_URL 또는 서비스계정 설정이 없다');
        this.warnedDisabled = true;
      }
      return false;
    }
    try {
      const token = await this.accessToken();
      const res = await fetch(this.url!, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'X-Trace-Id': event.id,
          'X-AX-Relay': `${this.source}-event-archive`,
        },
        body: JSON.stringify(event.payload),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`Event Archive returned HTTP ${res.status}`);
      return true;
    } catch (err) {
      // 업무 경로에 영향을 주지 않는다. 다음 배치에서 재시도한다(A-4).
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`아카이브 보관 실패 id=${event.id}: ${msg}`);
      return false;
    }
  }

  private async accessToken(): Promise<string> {
    const now = Date.now();
    if (this.token && this.token.expiresAt > now) return this.token.value;
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.clientId!,
      client_secret: this.clientSecret!,
    });
    const res = await fetch(this.tokenUrl!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`토큰 발급 실패 HTTP ${res.status}`);
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!json.access_token) throw new Error('토큰 응답에 access_token이 없다');
    // exp - 30s 까지만 캐시한다(문서 27 §3).
    this.token = {
      value: json.access_token,
      expiresAt: now + Math.max(0, (json.expires_in ?? 60) - 30) * 1000,
    };
    return this.token.value;
  }
}
