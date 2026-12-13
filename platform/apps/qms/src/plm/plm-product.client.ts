// PLM 제품 마스터(PartMaster·PartRevision)를 서비스 토큰으로 조회해 QMS 쓰기의 productId·productRevisionId를 검증하고 표시명을 준다(DEC-QMS-WEB-032, DEC-QP-001).
import { Injectable, Logger, ServiceUnavailableException, UnprocessableEntityException } from "@nestjs/common";

// PLM 실제 계약(AX-PLM docs/contracts/openapi.json 또는 Platform PLM 정본 /products)의 필요한 필드만.
type PlmPart = { id: string; part_number: string; name: string; site_id: string | null; project_id: string | null };
type PlmRevision = { id: string; part_master_id: string; revision: string; state: string };
type PlmSearch = { items: { object_type: string; id: string; number: string; title: string; site_id: string | null; project_id?: string | null }[] };
type PlatformProduct = { id: string; companyCode: string; productCode: string; productName: string; status: string; currentRevisionId: string | null };
type PlatformRevision = { id: string; productId: string; revisionCode: string; status: string; effectiveFrom?: string | null; effectiveTo?: string | null };
type PlatformCharacteristic = { id: string; revisionId: string; code: string; name: string; category: string; nominalValue?: string | null; lowerLimit?: string | null; upperLimit?: string | null; unit?: string | null; drawingRef?: string | null };
type PlatformProductPage = { items: PlatformProduct[] };
// QMS 쪽 표시 모델. 필드 이름은 기존 QMS 계약을 유지한다(DEC-QP-001 §2.1).
export type PlmProduct = { id: string; productCode: string; productName: string; status: string; currentRevisionId: string | null; discontinued: boolean };
// AX-PLM domains/core/contracts/openapi.yaml EngineeringChange(0.3.0-g2-2)의 필요한 필드만.
export type PlmEngineeringChange = { id: string; changeNo: string; type: "ECR" | "ECO"; status: string; title: string };
export type PlmProductHit ={ id: string; productCode: string; productName: string };
type Cached<T> = { value: T | null; expiresAt: number };

const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 1000;
const TIMEOUT_MS = 3000;

// "1000=SITE-A,SITE-B;2000=SITE-C" → 회사코드별 PLM site_id 집합(DEC-QP-001 §2.2).
export function parseSiteMap(raw: string | undefined): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const entry of (raw ?? "").split(";")) {
    const [company, sites] = entry.split("=").map((v) => v?.trim());
    if (!company || !sites) continue;
    map.set(company, new Set(sites.split(",").map((s) => s.trim()).filter(Boolean)));
  }
  return map;
}

// 리비전 목록(최신순)으로 표시 상태·현재 리비전·단종 여부를 정한다(DEC-QP-001 §2.3).
export function revisionSummary(revisions: PlmRevision[] | null) {
  if (revisions === null) return { status: "UNKNOWN", currentRevisionId: null, discontinued: false };
  if (revisions.length === 0) return { status: "NO_REVISION", currentRevisionId: null, discontinued: false };
  const released = revisions.find((r) => r.state === "Released");
  return {
    status: released ? "RELEASED" : revisions[0].state.toUpperCase(),
    currentRevisionId: released?.id ?? null,
    discontinued: revisions.every((r) => r.state === "Obsolete"),
  };
}

@Injectable()
export class PlmProductClient {
  private readonly logger = new Logger(PlmProductClient.name);
  private readonly baseUrl = process.env.PLM_API_BASE_URL?.replace(/\/$/, "");
  private readonly tokenUrl = process.env.PLM_TOKEN_URL;
  private readonly clientId = process.env.PLM_CLIENT_ID;
  private readonly clientSecret = process.env.PLM_CLIENT_SECRET;
  private readonly sites = parseSiteMap(process.env.PLM_SITE_IDS);
  private readonly contractMode = (process.env.PLM_API_CONTRACT ?? "parts").toLowerCase();
  private token?: { value: string; expiresAt: number };
  // ponytail: 프로세스 내 TTL 캐시(5분·1000건), 다중 인스턴스에서 변경 즉시 반영이 필요하면 PLM 이벤트 무효화로 교체.
  private readonly cache = new Map<string, Cached<unknown>>();

  get enabled() { return Boolean(this.baseUrl && this.tokenUrl && this.clientId && this.clientSecret); }

  // 회사에 배정된 PLM 사업장의 part만 참조할 수 있다. site_id 없는 part는 참조 불가.
  private inCompany(companyCode: string, siteId: string | null) { return Boolean(siteId && this.sites.get(companyCode)?.has(siteId)); }

  // 쓰기 검증. 미연계(개발)면 통과, PLM 장애면 503(fail-closed), 없거나 타사·단종이면 422.
  async assertProduct(companyCode: string, productId?: string, productRevisionId?: string) {
    if (!productId && !productRevisionId) return;
    if (!this.enabled) return;
    if (productRevisionId && !productId) throw new UnprocessableEntityException("productRevisionId requires productId");
    const product = await this.product(companyCode, productId!, true);
    if (!product) throw new UnprocessableEntityException(`Product ${productId} not found in PLM`);
    if (productRevisionId) {
      if (this.contractMode === "platform") {
        const revision = await this.get<PlatformRevision>(`revisions/${productRevisionId}`, true);
        if (!revision || revision.productId !== productId) throw new UnprocessableEntityException(`Revision ${productRevisionId} does not belong to product ${product.productCode}`);
        if (revision.status === "CANCELLED") throw new UnprocessableEntityException(`Revision ${revision.revisionCode} of ${product.productCode} is cancelled in PLM`);
      } else {
        const revision = await this.get<PlmRevision>(`revisions/${productRevisionId}`, true);
        if (!revision || revision.part_master_id !== productId) throw new UnprocessableEntityException(`Revision ${productRevisionId} does not belong to product ${product.productCode}`);
        if (revision.state === "Obsolete") throw new UnprocessableEntityException(`Revision ${revision.revision} of ${product.productCode} is obsolete in PLM`);
      }
    } else if (product.discontinued) {
      throw new UnprocessableEntityException(`Product ${product.productCode} is obsolete in PLM`);
    }
  }

  // 표시용 조회. 장애·미연계면 null(fail-open), 회사 사업장 밖이면 없는 것으로 본다.
  async product(companyCode: string, id: string, strict = false): Promise<PlmProduct | null> {
    if (this.contractMode === "platform") {
      const p = await this.get<PlatformProduct>(`products/${id}`, strict);
      if (!p || p.companyCode !== companyCode) return null;
      return {
        id: p.id,
        productCode: p.productCode,
        productName: p.productName,
        status: p.status,
        currentRevisionId: p.currentRevisionId ?? null,
        discontinued: p.status === "OBSOLETE",
      };
    }
    const part = await this.get<PlmPart>(`parts/${id}`, strict);
    if (!part || !this.inCompany(companyCode, part.site_id)) return null;
    const revisions = await this.get<PlmRevision[]>(`parts/${id}/revisions`, strict);
    return { id: part.id, productCode: part.part_number, productName: part.name, ...revisionSummary(revisions) };
  }

  async search(companyCode: string, q: string): Promise<PlmProductHit[]> {
    if (this.contractMode === "platform") {
      const page = await this.get<PlatformProductPage>(`products?${new URLSearchParams({ q, size: "20" })}`, true, false);
      return (page?.items ?? [])
        .filter((item) => item.companyCode === companyCode && item.status !== "OBSOLETE")
        .map((item) => ({ id: item.id, productCode: item.productCode, productName: item.productName }));
    }
    const page = await this.get<PlmSearch>(`search?${new URLSearchParams({ q, object_type: "PartMaster", limit: "20" })}`, true, false);
    // project part는 서비스 계정 project 범위(REQ-QP-001 R1) 전까지 상세가 404라 선택할 수 없으므로 후보에서 뺀다(B-03 F-01).
    return (page?.items ?? [])
      .filter((item) => item.object_type === "PartMaster" && !item.project_id && this.inCompany(companyCode, item.site_id))
      .map((item) => ({ id: item.id, productCode: item.number, productName: item.title }));
  }

  // PLM ECR/ECO 조회(DEC-QMS-WEB-044). 변경 상태는 자주 바뀌므로 캐시하지 않는다. 미연계면 null·빈 목록, 장애면 503.
  // ponytail: PLM 계약에 사업장 필드가 없어 회사 범위는 서비스 계정 열람 범위에 맡긴다, 계약에 site_id가 생기면 inCompany로 거른다.
  async engineeringChange(id: string): Promise<PlmEngineeringChange | null> {
    if (!this.enabled) return null;
    const c = await this.get<PlmEngineeringChange>(`engineering-changes/${encodeURIComponent(id)}`, true, false);
    return c && { id: c.id, changeNo: c.changeNo, type: c.type, status: c.status, title: c.title };
  }
  async engineeringChanges(status?: string): Promise<PlmEngineeringChange[]> {
    if (!this.enabled) return [];
    const page = await this.get<PlmEngineeringChange[]>(`engineering-changes${status ? `?${new URLSearchParams({ status })}` : ""}`, true, false);
    return (page ?? []).map((c) => ({ id: c.id, changeNo: c.changeNo, type: c.type, status: c.status, title: c.title }));
  }

  // R3 일자별 유효 리비전 조회 (Platform PLM 정본 전용).
  async effectiveRevisions(productId: string, asOf: string): Promise<PlatformRevision[]> {
    if (this.contractMode !== "platform") return [];
    const rows = await this.get<PlatformRevision[]>(
      `products/${productId}/revisions?${new URLSearchParams({ status: "RELEASED", asOf })}`,
      false,
      false,
    );
    return rows ?? [];
  }

  // R4 리비전별 특별특성(CC/SC/KPC) 조회 (Platform PLM 정본 전용, DEC-QP-002).
  async characteristics(revisionId: string): Promise<PlatformCharacteristic[]> {
    if (this.contractMode !== "platform") return [];
    const rows = await this.get<PlatformCharacteristic[]>(`revisions/${revisionId}/characteristics`, false, false);
    return rows ?? [];
  }

  // R5 리비전 릴리즈 이벤트 수신 시 해당 제품 캐시 즉시 무효화.
  invalidateProduct(productId: string): number {
    let removed = 0;
    for (const key of [`products/${productId}`, `parts/${productId}`, `parts/${productId}/revisions`]) {
      if (this.cache.delete(key)) removed += 1;
    }
    return removed;
  }

  private async get<T>(path: string, strict: boolean, useCache = true): Promise<T | null> {
    if (!this.enabled) { if (strict) throw new ServiceUnavailableException("PLM integration is not configured"); return null; }
    const hit = useCache ? this.cache.get(path) : undefined;
    if (hit && hit.expiresAt > Date.now()) return hit.value as T | null;
    try {
      const response = await fetch(`${this.baseUrl}/${path}`, { headers: { Authorization: `Bearer ${await this.accessToken()}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      // 404는 "없음"(PLM 열람 범위 밖 포함)으로 캐시한다. 그 밖의 오류는 장애로 본다.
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
