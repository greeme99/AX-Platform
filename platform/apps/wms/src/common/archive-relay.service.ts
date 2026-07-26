// Event Archive에 서비스계정 토큰으로 원문을 독립 전달한다.
import { Logger } from "@nestjs/common";

interface ArchivableEvent { id: string; payload: unknown; }
interface TokenCache { value: string; expiresAt: number; }

export class ArchiveRelay {
  private readonly logger = new Logger(ArchiveRelay.name);
  private readonly url = process.env.ARCHIVE_URL;
  private readonly tokenUrl = process.env.ARCHIVE_TOKEN_URL;
  private readonly clientId = process.env.ARCHIVE_CLIENT_ID;
  private readonly clientSecret = process.env.ARCHIVE_CLIENT_SECRET;
  private token?: TokenCache;
  private warnedDisabled = false;

  constructor(private readonly source: string) {}

  get enabled() { return Boolean(this.url && this.tokenUrl && this.clientId && this.clientSecret); }

  async archive(event: ArchivableEvent): Promise<boolean> {
    if (!this.enabled) {
      if (!this.warnedDisabled) { this.logger.warn("Event Archive relay is disabled because URL or service-account configuration is missing"); this.warnedDisabled = true; }
      return false;
    }
    try {
      const token = await this.accessToken();
      const response = await fetch(this.url!, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "X-Trace-Id": event.id, "X-AX-Relay": `${this.source}-event-archive` }, body: JSON.stringify(event.payload), signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`Archive returned HTTP ${response.status}`);
      return true;
    } catch (error) {
      this.logger.error(`Archive delivery failed id=${event.id}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  private async accessToken(): Promise<string> {
    const now = Date.now();
    if (this.token && this.token.expiresAt > now) return this.token.value;
    const response = await fetch(this.tokenUrl!, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "client_credentials", client_id: this.clientId!, client_secret: this.clientSecret! }), signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`Token endpoint returned HTTP ${response.status}`);
    const body = await response.json() as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error("Token response is missing access_token");
    this.token = { value: body.access_token, expiresAt: now + Math.max(0, (body.expires_in ?? 60) - 30) * 1000 };
    return this.token.value;
  }
}
