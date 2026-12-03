// PLM 제품 마스터를 서비스 토큰으로 조회해 QMS 쓰기의 productId·productRevisionId를 검증하고 표시명을 준다(DEC-QMS-WEB-032).
import { Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from "@nestjs/common";

export type PlmProduct = { id: string; companyCode: string; productCode: string; productName: string; status: string; currentRevisionId: string | null };
export type PlmRevision = { id: string; productId: string; revisionCode: string; status: string };
type Cached<T> = { value: T | null; expiresAt: number };

const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 1000;
const TIMEOUT_MS = 3000;

@Injectable()
export class PlmProductClient {
  private readonly logger = new Logger(PlmProductClient.name);
  private readonly baseUrl = process.env.PLM_API_BASE_URL?.replace(/\/$/, "");
  private readonly tokenUrl = process.env.PLM_TOKEN_URL;
  private readonly clientId = process.env.PLM_CLIENT_ID;
  private readonly clientSecret = process.env.PLM_CLIENT_SECRET;
  private token?: { value: string; expiresAt: number };
  // ponytail: 프로세스 내 TTL 캐시(5분·1000건), 다중 인스턴스에서 변경 즉시 반영이 필요하면 PLM 이벤트 무효화로 교체.
  private readonly cache = new Map<string, Cached<unknown>>();

  get enabled() { return Boolean(this.baseUrl && this.tokenUrl && this.clientId && this.clientSecret); }

  // 쓰기 검증. 미연계(개발)면 통과, PLM 장애면 503(fail-closed), 없거나 타사 제품이면 422.
  async assertProduct(companyCode: string, productId?: string, productRevisionId?: string) {
    if (!productId && !productRevisionId) return;
    if (!this.enabled) return;
    if (productRevisionId && !productId) throw new UnprocessableEntityException("productRevisionId requires productId");
    const product = await this.product(companyCode, productId!, true);
    if (!product) throw new UnprocessableEntityException(`Product ${productId} not found in PLM`);
    if (product.status === "OBSOLETE") throw new UnprocessableEntityException(`Product ${product.productCode} is obsolete in PLM`);
    if (productRevisionId) {
      const revision = await this.get<PlmRevision>(`revisions/${productRevisionId}`, true);
      if (!revision || revision.productId !== productId) throw new UnprocessableEntityException(`Revision ${productRevisionId} does not belong to product ${product.productCode}`);
    }
  }

  // 표시용 조회. 장애·미연계면 null(fail-open), 회사가 다르면 없는 것으로 본다.
  async product(companyCode: string, id: string, strict = false): Promise<PlmProduct | null> {
    const row = await this.get<PlmProduct>(`products/${id}`, strict);
    return row && row.companyCode === companyCode ? row : null;
  }

  async search(companyCode: string, q: string): Promise<PlmProduct[]> {
    const page = await this.get<{ items: PlmProduct[] }>(`products?${new URLSearchParams({ q, size: "20" })}`, true, false);
    return (page?.items ?? []).filter((p) => p.companyCode === companyCode);
  }

  private async get<T>(path: string, strict: boolean, useCache = true): Promise<T | null> {
    if (!this.enabled) { if (strict) throw new ServiceUnavailableException("PLM integration is not configured"); return null; }
    const hit = useCache ? this.cache.get(path) : undefined;
    if (hit && hit.expiresAt > Date.now()) return hit.value as T | null;
    try {
      const response = await fetch(`${this.baseUrl}/${path}`, { headers: { Authorization: `Bearer ${await this.accessToken()}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      // 404는 "없음"으로 캐시한다. 그 밖의 오류는 장애로 본다.
      if (response.status === 404) return this.remember(path, null, useCache);
      if (!response.ok) throw new Error(`PLM returned HTTP ${response.status}`);
      return this.remember(path, (await response.json()) as T, useCache);
    } catch (error) {
      this.logger.warn(`PLM lookup failed ${path}: ${error instanceof Error ? error.message : String(error)}`);
      if (strict) throw new ServiceUnavailableException("PLM product master is unavailable");
      return null;
    }
  }

  private remember<T>(path: string, value: T | null, useCache: boolean) {
    if (!useCache) return value;
    if (this.cache.size >= MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(path, { value, expiresAt: Date.now() + TTL_MS });
    return value;
  }

  private async accessToken() {
    const now = Date.now();
    if (this.token && this.token.expiresAt > now) return this.token.value;
    const response = await fetch(this.tokenUrl!, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "client_credentials", client_id: this.clientId!, client_secret: this.clientSecret! }), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`Token endpoint returned HTTP ${response.status}`);
    const body = (await response.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error("Token response is missing access_token");
    this.token = { value: body.access_token, expiresAt: now + Math.max(0, (body.expires_in ?? 60) - 30) * 1000 };
    return this.token.value;
  }
}
