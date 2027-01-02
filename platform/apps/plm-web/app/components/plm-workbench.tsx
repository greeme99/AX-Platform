// PLM 제품·Revision·EBOM·설계변경(ECR/ECO) 업무 API를 조작하는 Workbench 화면이다.
"use client";

import { FormEvent, type ReactNode, useEffect, useState } from "react";
import {
  DashboardKpiGrid,
  DashboardMenuGrid,
  DashboardSection,
  statusFor,
  trendFor,
  type DashboardKpi,
} from "./ax-dashboard";
import { ChangePanel, type EngineeringChangeRecord } from "./change-panel";
import { CompliancePanel } from "./compliance-panel";
import { GuideMenu } from "./GuideMenu";
import { DocumentPanel } from "./document-panel";
import { EbomPanel, type ProductSummary, type RevisionSummary } from "./ebom-panel";

type TabId = "products" | "bom" | "changes" | "documents" | "compliance";

const TAB_LABELS: Record<TabId, string> = {
  products: "제품·Revision",
  bom: "EBOM·Where-used",
  changes: "변경 관리 (ECR/ECO)",
  documents: "설계 문서·특별특성",
  compliance: "규제·EOL",
};

type Health = {
  status?: string;
  service?: string;
};

type ApiError = {
  detail?: string;
  message?: string | string[];
  error?: string;
};

const initialProduct = {
  productCode: "",
  productName: "",
  productType: "PRODUCT",
  productGroup: "",
  baseUom: "EA",
};

function messageOf(value: unknown) {
  if (typeof value === "object" && value !== null) {
    const error = value as ApiError;
    if (error.detail) return error.detail;
    if (Array.isArray(error.message)) return error.message.join(", ");
    if (error.message) return error.message;
    if (error.error) return error.error;
  }
  return "요청을 처리하지 못했습니다.";
}

function idempotencyKey() {
  return crypto.randomUUID();
}

function PortalShell({
  activeTab,
  onSelectTab,
  children,
}: {
  activeTab: TabId;
  onSelectTab: (tab: TabId) => void;
  children: ReactNode;
}) {
  return (
    <main className="mes-shell">
      <header className="mes-header" data-ax-current-menu={TAB_LABELS[activeTab]}>
        <div className="mes-brand">
          <strong>AX-PLM</strong>
          <span>PLM HQ</span>
        </div>
        <div className="mes-tools" data-ax-tools>
          <GuideMenu />
          <span className="mes-search">⌕ 제품, Revision, BOM, ECR/ECO</span>
        </div>
      </header>
      <nav className="mes-nav" aria-label="PLM 업무 메뉴">
        <span onClick={() => onSelectTab("products")} title="홈">
          <svg className="ax-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
            <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
          </svg>
        </span>
        <span onClick={() => onSelectTab("products")}>☆ MY</span>
        <div className="mes-nav-divider" />
        {(Object.keys(TAB_LABELS) as TabId[]).map((tabId) => (
          <span
            key={tabId}
            className={activeTab === tabId ? "active" : ""}
            aria-current={activeTab === tabId ? "page" : undefined}
            onClick={() => onSelectTab(tabId)}
          >
            {TAB_LABELS[tabId]}
          </span>
        ))}
      </nav>
      <div className="mes-layout">
        <aside className="mes-sidebar">
          <div className="mes-sidebar-head">
            <strong>AX-PLM Core</strong>
            <small>5개 영역 · v1.3.0 완결</small>
          </div>
          <section>
            <h2>제품 관리</h2>
            <span onClick={() => onSelectTab("products")} style={{ cursor: "pointer" }}>• 제품·Revision 목록</span>
            <span onClick={() => onSelectTab("products")} style={{ cursor: "pointer" }}>• 유효일자(asOf) 조회</span>
          </section>
          <section>
            <h2>설계 구조</h2>
            <span onClick={() => onSelectTab("bom")} style={{ cursor: "pointer" }}>• EBOM 구성·승인</span>
            <span onClick={() => onSelectTab("bom")} style={{ cursor: "pointer" }}>• Where-used 역전개</span>
          </section>
          <section>
            <h2>변경 관리</h2>
            <span onClick={() => onSelectTab("changes")} style={{ cursor: "pointer" }}>• ECR 영향분석·승인</span>
            <span onClick={() => onSelectTab("changes")} style={{ cursor: "pointer" }}>• ECO 시행·Baseline 릴리즈</span>
          </section>
          <section>
            <h2>설계 문서·품질</h2>
            <span onClick={() => onSelectTab("documents")} style={{ cursor: "pointer" }}>• 설계 문서 릴리즈</span>
            <span onClick={() => onSelectTab("documents")} style={{ cursor: "pointer" }}>• 특별특성(CC/SC/KPC)</span>
          </section>
          <section>
            <h2>규제·EOL</h2>
            <span onClick={() => onSelectTab("compliance")} style={{ cursor: "pointer" }}>• RoHS/REACH 롤업</span>
            <span onClick={() => onSelectTab("compliance")} style={{ cursor: "pointer" }}>• 공용부품·EOL 리스크</span>
          </section>
        </aside>
        <div className="mes-content">{children}</div>
      </div>
    </main>
  );
}

export function PlmWorkbench() {
  const [activeTab, setActiveTab] = useState<TabId>("products");
  const [token, setToken] = useState("");
  const [health, setHealth] = useState("확인 전");
  const [notice, setNotice] = useState("PLM API 4040 연결을 확인하세요.");
  const [products, setProducts] = useState<ProductSummary[]>([]);
  const [productGroupFilter, setProductGroupFilter] = useState("");
  const [selectedProduct, setSelectedProduct] = useState<ProductSummary | null>(null);
  const [revisions, setRevisions] = useState<RevisionSummary[]>([]);
  const [selectedRevision, setSelectedRevision] = useState<RevisionSummary | null>(null);
  const [asOfFilter, setAsOfFilter] = useState("");
  const [changes, setChanges] = useState<EngineeringChangeRecord[]>([]);
  const [productForm, setProductForm] = useState(initialProduct);
  const [revisionCode, setRevisionCode] = useState("A");
  const [revisionEffectiveFrom, setRevisionEffectiveFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setToken(sessionStorage.getItem("plm-workbench-access-token") ?? "");
  }, []);

  useEffect(() => {
    const win = window as unknown as {
      AX_USER?: Record<string, unknown>;
      AX_LOGOUT?: () => Promise<void>;
    };
    let claims: Record<string, unknown> = {};
    if (token && token.split(".").length >= 2) {
      try {
        const b64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
        claims = JSON.parse(atob(b64)) as Record<string, unknown>;
      } catch {
        claims = {};
      }
    }
    const rawRoles = Array.isArray(claims.roles) ? claims.roles.map(String) : ["plm:engineer"];
    win.AX_USER = {
      name: String(claims.name ?? claims.preferred_username ?? "PLM 사용자"),
      email: String(claims.email ?? "plm@ax-edp.local"),
      empNo: String(claims.emp_no ?? claims.sub ?? "PLM-DEV"),
      dept: String(claims.dept ?? "PLM 설계팀"),
      title: String(claims.title ?? "엔지니어"),
      companyCode: String(claims.company_code ?? "1000"),
      plantCode: Array.isArray(claims.plant_codes) ? String(claims.plant_codes[0] ?? "P100") : "P100",
      roles: rawRoles,
    };
    win.AX_LOGOUT = async () => {
      sessionStorage.removeItem("plm-workbench-access-token");
      setToken("");
    };
  }, [token]);

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (token) headers.set("authorization", `Bearer ${token}`);
    if (init.body) headers.set("content-type", "application/json");
    if (init.method && init.method !== "GET") headers.set("idempotency-key", idempotencyKey());

    const response = await fetch(`/api/plm/${path}`, { ...init, headers, cache: "no-store" });
    const body = (await response.json().catch(() => ({}))) as unknown;
    if (!response.ok) throw new Error(messageOf(body));
    return body as T;
  }

  async function checkHealth() {
    setBusy(true);
    try {
      const value = await request<Health>("health");
      setHealth(value.status ?? "응답 수신");
      setNotice(`${value.service ?? "PLM"} 준비 상태를 확인했습니다.`);
    } catch (error) {
      setHealth("연결 실패");
      setNotice(error instanceof Error ? error.message : "PLM API에 연결할 수 없습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function loadProducts() {
    setBusy(true);
    try {
      const params = new URLSearchParams({ size: "50" });
      if (productGroupFilter.trim()) params.set("productGroup", productGroupFilter.trim());
      const value = await request<{ items: ProductSummary[] }>(`products?${params.toString()}`);
      setProducts(value.items);
      setNotice(`제품 ${value.items.length}건을 조회했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "제품을 조회하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function loadRevisions(product: ProductSummary, asOf = asOfFilter) {
    setSelectedProduct(product);
    setSelectedRevision(null);
    setBusy(true);
    try {
      const params = new URLSearchParams();
      if (asOf) params.set("asOf", asOf);
      const suffix = params.toString() ? `?${params.toString()}` : "";
      const value = await request<RevisionSummary[] | { data: RevisionSummary[] }>(`products/${product.id}/revisions${suffix}`);
      const rows = Array.isArray(value) ? value : value.data;
      setRevisions(rows);
      setNotice(`${product.productCode} Revision ${rows.length}건을 조회했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Revision을 조회하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function createProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const payload = {
        ...productForm,
        productGroup: productForm.productGroup.trim() || undefined,
      };
      const created = await request<ProductSummary>("products", { method: "POST", body: JSON.stringify(payload) });
      setProductForm(initialProduct);
      setNotice(`${created.productCode} 제품을 생성했습니다.`);
      await loadProducts();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "제품을 생성하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function createRevision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProduct) return;
    setBusy(true);
    try {
      const created = await request<RevisionSummary>(`products/${selectedProduct.id}/revisions`, {
        method: "POST",
        body: JSON.stringify({
          revisionCode,
          effectiveFrom: revisionEffectiveFrom || undefined,
        }),
      });
      setNotice(`${created.revisionCode} Revision을 생성했습니다.`);
      await loadRevisions(selectedProduct);
      setSelectedRevision(created);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Revision을 생성하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function transition(action: "submit" | "review" | "release") {
    if (!selectedRevision) return;
    setBusy(true);
    try {
      const body = action === "submit" ? undefined : JSON.stringify({ comment });
      const updated = await request<RevisionSummary>(`revisions/${selectedRevision.id}/${action}`, { method: "POST", body });
      setNotice(`${updated.revisionCode}을 ${action} 처리했습니다.`);
      if (selectedProduct) await loadRevisions(selectedProduct);
      setSelectedRevision(updated);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "상태 전이를 처리하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  function saveToken(value: string) {
    setToken(value);
    sessionStorage.setItem("plm-workbench-access-token", value);
  }

  const openChanges = changes.filter((c) => !["COMPLETED", "REJECTED", "CANCELLED", "CONVERTED"].includes(c.status)).length;
  const dashboardKpis: DashboardKpi[] = [
    { id: "products", title: "등록 제품", value: products.length, unit: "개", status: "normal", ...trendFor(products.length, "개") },
    { id: "activeProducts", title: "활성 제품", value: products.filter((p) => p.status !== "INACTIVE" && p.status !== "OBSOLETE").length, unit: "개", status: "normal", ...trendFor(products.filter((p) => p.status !== "INACTIVE" && p.status !== "OBSOLETE").length, "개") },
    { id: "revisions", title: "Revision", value: revisions.length, unit: "건", status: "normal", ...trendFor(revisions.length, "건") },
    { id: "pendingRevisions", title: "승인 대기 Revision", value: revisions.filter((r) => r.status === "IN_REVIEW").length, unit: "건", status: statusFor(revisions.filter((r) => r.status === "IN_REVIEW").length, { warning: 3, danger: 10 }), ...trendFor(revisions.filter((r) => r.status === "IN_REVIEW").length, "건") },
    { id: "released", title: "릴리즈 완료", value: revisions.filter((r) => r.status === "RELEASED").length, unit: "건", status: "normal", ...trendFor(revisions.filter((r) => r.status === "RELEASED").length, "건") },
    { id: "openChanges", title: "진행 중 ECR/ECO", value: openChanges, unit: "건", status: statusFor(openChanges, { warning: 5, danger: 15 }), ...trendFor(openChanges, "건") },
  ];

  const dashboardMenus = [
    { id: "products", label: "제품·Revision", caption: "마스터·유효일자", tone: "purple" as const },
    { id: "bom", label: "EBOM·Where-used", caption: "구성·역전개", tone: "cyan" as const },
    { id: "changes", label: "ECR·ECO 변경관리", caption: "영향분석·릴리즈", tone: "green" as const },
  ];

  return (
    <PortalShell activeTab={activeTab} onSelectTab={setActiveTab}>
      <div className="mx-auto max-w-7xl space-y-6">
        <DashboardSection title="주요 KPI" hint="PLM API 4040">
          <DashboardKpiGrid items={dashboardKpis} />
        </DashboardSection>
        <DashboardSection title="업무 영역">
          <DashboardMenuGrid items={dashboardMenus} />
        </DashboardSection>

        <header className="page-heading">
          <p className="text-sm font-semibold tracking-[0.22em] text-cyan-300">AX PLATFORM · PLM</p>
          <div className="mt-3 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
            <div>
              <h1 className="text-3xl font-bold">PLM Workbench</h1>
              <p className="mt-2 text-slate-300">제품·Revision·EBOM·설계변경(ECR/ECO) 전 주기를 통합 관리합니다.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button className={`button ${activeTab === "products" ? "" : "secondary"}`} onClick={() => setActiveTab("products")} type="button">제품·Revision</button>
              <button className={`button ${activeTab === "bom" ? "" : "secondary"}`} onClick={() => setActiveTab("bom")} type="button">EBOM·Where-used</button>
              <button className={`button ${activeTab === "changes" ? "" : "secondary"}`} onClick={() => setActiveTab("changes")} type="button">ECR/ECO 변경관리</button>
              <button className={`button ${activeTab === "documents" ? "" : "secondary"}`} onClick={() => setActiveTab("documents")} type="button">설계 문서·특별특성</button>
              <button className={`button ${activeTab === "compliance" ? "" : "secondary"}`} onClick={() => setActiveTab("compliance")} type="button">규제·EOL</button>
              <button className="button secondary" disabled={busy} onClick={checkHealth} type="button">API 상태 {health}</button>
            </div>
          </div>
        </header>

        <section className="token-panel">
          <label className="label" htmlFor="access-token">역할별 Keycloak Access Token</label>
          <div className="mt-2 flex flex-col gap-3 md:flex-row">
            <input id="access-token" className="input flex-1" onChange={(event) => saveToken(event.target.value)} placeholder="Bearer 접두어 없이 토큰만 입력" type="password" value={token} />
            <button className="button secondary" onClick={() => saveToken("")} type="button">세션 토큰 지우기</button>
          </div>
          <p className="mt-2 text-sm text-amber-100/80">토큰은 이 브라우저 탭 세션에만 보관됩니다. Engineer·Reviewer·Approver 토큰을 단계마다 교체하세요.</p>
        </section>

        <p aria-live="polite" className="notice">{notice}</p>

        {activeTab === "products" && (
          <div className="grid gap-6 xl:grid-cols-[1.05fr_0.95fr]">
            <section className="panel">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2>제품</h2>
                <div className="flex gap-2">
                  <input className="input" onChange={(e) => setProductGroupFilter(e.target.value)} placeholder="제품군 필터(R6)" value={productGroupFilter} />
                  <button className="button secondary" disabled={busy} onClick={loadProducts} type="button">제품 조회</button>
                </div>
              </div>
              <form className="mt-5 grid gap-3 sm:grid-cols-2" onSubmit={createProduct}>
                <input className="input" onChange={(event) => setProductForm({ ...productForm, productCode: event.target.value })} placeholder="제품 코드" required value={productForm.productCode} />
                <input className="input" onChange={(event) => setProductForm({ ...productForm, productName: event.target.value })} placeholder="제품명" required value={productForm.productName} />
                <select className="input" onChange={(event) => setProductForm({ ...productForm, productType: event.target.value })} value={productForm.productType}>
                  <option value="PRODUCT">완제품</option>
                  <option value="SEMI_PRODUCT">반제품</option>
                  <option value="RAW_MATERIAL">원자재</option>
                  <option value="COMPONENT">부품</option>
                </select>
                <input className="input" onChange={(event) => setProductForm({ ...productForm, productGroup: event.target.value })} placeholder="제품군 코드 (선택)" value={productForm.productGroup} />
                <input className="input sm:col-span-2" onChange={(event) => setProductForm({ ...productForm, baseUom: event.target.value })} placeholder="기준 단위 (예: EA)" required value={productForm.baseUom} />
                <button className="button sm:col-span-2" disabled={busy} type="submit">Engineer로 제품 생성</button>
              </form>
              <div className="mt-6 max-h-[26rem] space-y-2 overflow-auto pr-1">
                {products.map((product) => (
                  <button className={`record ${selectedProduct?.id === product.id ? "selected" : ""}`} key={product.id} onClick={() => loadRevisions(product)} type="button">
                    <span>
                      <strong>{product.productCode}</strong>
                      <small>{product.productName}{product.productGroup ? ` · [${product.productGroup}]` : ""}</small>
                    </span>
                    <span className="badge">{product.status ?? product.productType}</span>
                  </button>
                ))}
                {products.length === 0 && <p className="empty">제품 조회를 실행하면 목록이 표시됩니다.</p>}
              </div>
            </section>

            <section className="panel">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2>Revision</h2>
                {selectedProduct && (
                  <div className="flex gap-2">
                    <input className="input" onChange={(e) => setAsOfFilter(e.target.value)} title="유효 기준일자(R3)" type="date" value={asOfFilter} />
                    <button className="button secondary" disabled={busy} onClick={() => loadRevisions(selectedProduct, asOfFilter)} type="button">기준일 조회</button>
                  </div>
                )}
              </div>
              {selectedProduct ? (
                <>
                  <p className="mt-2 text-sm text-slate-300"><strong>{selectedProduct.productCode}</strong> · {selectedProduct.productName}</p>
                  <form className="mt-4 grid gap-2 sm:grid-cols-3" onSubmit={createRevision}>
                    <input className="input" onChange={(event) => setRevisionCode(event.target.value)} placeholder="Revision 코드" required value={revisionCode} />
                    <input className="input" onChange={(event) => setRevisionEffectiveFrom(event.target.value)} title="효력 시작일" type="date" value={revisionEffectiveFrom} />
                    <button className="button" disabled={busy} type="submit">Revision 생성</button>
                  </form>
                  <div className="mt-5 max-h-52 space-y-2 overflow-auto pr-1">
                    {revisions.map((revision) => (
                      <button className={`record ${selectedRevision?.id === revision.id ? "selected" : ""}`} key={revision.id} onClick={() => setSelectedRevision(revision)} type="button">
                        <span>
                          <strong>Rev. {revision.revisionCode}</strong>
                          <small>효력: {revision.effectiveFrom ? revision.effectiveFrom.slice(0, 10) : "미지정"}{revision.effectiveTo ? ` ~ ${revision.effectiveTo.slice(0, 10)}` : ""}</small>
                        </span>
                        <span className="badge">{revision.status}</span>
                      </button>
                    ))}
                    {revisions.length === 0 && <p className="empty">Revision이 없습니다.</p>}
                  </div>
                  <div className="mt-6 border-t border-slate-700 pt-5">
                    <p className="text-sm text-slate-300">선택한 Revision. {selectedRevision ? `Rev. ${selectedRevision.revisionCode} · ${selectedRevision.status}` : "없음"}</p>
                    <input className="input mt-3 w-full" onChange={(event) => setComment(event.target.value)} placeholder="Review 또는 Release 의견" value={comment} />
                    <div className="mt-3 grid gap-2 sm:grid-cols-3">
                      <button className="button secondary" disabled={selectedRevision?.status !== "DRAFT" || busy} onClick={() => transition("submit")} type="button">Engineer 제출</button>
                      <button className="button secondary" disabled={selectedRevision?.status !== "IN_REVIEW" || !comment.trim() || busy} onClick={() => transition("review")} type="button">Reviewer 검토</button>
                      <button className="button" disabled={selectedRevision?.status !== "IN_REVIEW" || !comment.trim() || busy} onClick={() => transition("release")} type="button">Approver 릴리즈</button>
                    </div>
                  </div>
                </>
              ) : <p className="empty mt-5">왼쪽에서 제품을 선택하세요.</p>}
            </section>
          </div>
        )}

        {activeTab === "bom" && (
          <EbomPanel
            busy={busy}
            products={products}
            request={request}
            selectedProduct={selectedProduct}
            selectedRevision={selectedRevision}
            setBusy={setBusy}
            setNotice={setNotice}
          />
        )}

        {activeTab === "changes" && (
          <ChangePanel
            busy={busy}
            changes={changes}
            products={products}
            request={request}
            selectedProduct={selectedProduct}
            selectedRevision={selectedRevision}
            setBusy={setBusy}
            setChanges={setChanges}
            setNotice={setNotice}
          />
        )}
        {activeTab === "documents" && (
          <DocumentPanel
            busy={busy}
            request={request}
            selectedProduct={selectedProduct}
            selectedRevision={selectedRevision}
            setBusy={setBusy}
            setNotice={setNotice}
          />
        )}

        {activeTab === "compliance" && (
          <CompliancePanel
            busy={busy}
            products={products}
            request={request}
            selectedProduct={selectedProduct}
            selectedRevision={selectedRevision}
            setBusy={setBusy}
            setNotice={setNotice}
          />
        )}
      </div>
    </PortalShell>
  );
}
