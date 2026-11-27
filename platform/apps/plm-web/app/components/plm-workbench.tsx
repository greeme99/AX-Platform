// PLM 제품과 Revision 업무 API를 조작하는 개발용 Workbench 화면이다.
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

type Product = {
  id: string;
  productCode: string;
  productName: string;
  productType: string;
  baseUom: string;
  status?: string;
};

type Revision = {
  id: string;
  revisionCode: string;
  status: string;
  createdAt?: string;
};

type Health = {
  status?: string;
  service?: string;
};

type ApiError = {
  message?: string | string[];
  error?: string;
};

const initialProduct = { productCode: "", productName: "", productType: "PRODUCT", baseUom: "EA" };

function messageOf(value: unknown) {
  if (typeof value === "object" && value !== null) {
    const error = value as ApiError;
    if (Array.isArray(error.message)) return error.message.join(", ");
    if (error.message) return error.message;
    if (error.error) return error.error;
  }
  return "요청을 처리하지 못했습니다.";
}

function idempotencyKey() {
  return crypto.randomUUID();
}

function PortalShell({ children }: { children: ReactNode }) {
  return <main className="mes-shell">
    <header className="mes-header"><div className="mes-brand"><strong>AX-PLM</strong><span>PLM HQ</span></div><div className="mes-tools"><span className="mes-search">⌕ 제품, Revision, BOM 검색</span><span className="mes-user">● PLM 관리자</span></div></header>
    <nav className="mes-nav" aria-label="PLM 업무 메뉴"><span title="홈"><svg className="ax-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></span><span>☆ MY</span><div className="mes-nav-divider" /><span className="active">제품 관리</span><span>BOM</span><span>Revision</span><span>변경 관리</span><span>설계 문서</span><span>릴리즈 이력</span></nav>
    <div className="mes-layout"><aside className="mes-sidebar"><div className="mes-sidebar-head"><strong>제품 관리</strong><small>3개 그룹 · 6개 메뉴</small></div><section><h2>제품 관리</h2><span>• 제품 목록</span><span>• Revision 관리</span></section><section><h2>변경 관리</h2><span>• Revision 승인</span><span>• 릴리즈 이력</span></section><section><h2>설계 기준</h2><span>• BOM</span><span>• 설계 문서</span></section></aside><div className="mes-content">{children}</div></div>
  </main>;
}

export function PlmWorkbench() {
  const [token, setToken] = useState("");
  const [health, setHealth] = useState("확인 전");
  const [notice, setNotice] = useState("PLM API 4040 연결을 확인하세요.");
  const [products, setProducts] = useState<Product[]>([]);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [selectedRevision, setSelectedRevision] = useState<Revision | null>(null);
  const [productForm, setProductForm] = useState(initialProduct);
  const [revisionCode, setRevisionCode] = useState("A");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setToken(sessionStorage.getItem("plm-workbench-access-token") ?? "");
  }, []);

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
      const value = await request<{ items: Product[] }>("products?size=50");
      const rows = value.items;
      setProducts(rows);
      setNotice(`제품 ${rows.length}건을 조회했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "제품을 조회하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function loadRevisions(product: Product) {
    setSelectedProduct(product);
    setSelectedRevision(null);
    setBusy(true);
    try {
      const value = await request<Revision[] | { data: Revision[] }>(`products/${product.id}/revisions`);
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
      const created = await request<Product>("products", { method: "POST", body: JSON.stringify(productForm) });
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
      const created = await request<Revision>(`products/${selectedProduct.id}/revisions`, {
        method: "POST",
        body: JSON.stringify({ revisionCode }),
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
      const updated = await request<Revision>(`revisions/${selectedRevision.id}/${action}`, { method: "POST", body });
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

  // 전사 대시보드 룩앤필 통일 (2026-07-31). SSOT는 app/components/ax-dashboard.tsx.
  const dashboardKpis: DashboardKpi[] = [
    { id: "products", title: "등록 제품", value: products.length, unit: "개", status: "normal", ...trendFor(products.length, "개") },
    { id: "activeProducts", title: "활성 제품", value: products.filter((p) => p.status !== "INACTIVE").length, unit: "개", status: "normal", ...trendFor(products.filter((p) => p.status !== "INACTIVE").length, "개") },
    { id: "revisions", title: "Revision", value: revisions.length, unit: "건", status: "normal", ...trendFor(revisions.length, "건") },
    { id: "draftRevisions", title: "작성 중 Revision", value: revisions.filter((r) => r.status === "DRAFT").length, unit: "건", status: statusFor(revisions.filter((r) => r.status === "DRAFT").length, { warning: 5, danger: 20 }), ...trendFor(revisions.filter((r) => r.status === "DRAFT").length, "건") },
    { id: "pendingRevisions", title: "승인 대기 Revision", value: revisions.filter((r) => r.status === "IN_REVIEW").length, unit: "건", status: statusFor(revisions.filter((r) => r.status === "IN_REVIEW").length, { warning: 3, danger: 10 }), ...trendFor(revisions.filter((r) => r.status === "IN_REVIEW").length, "건") },
    { id: "released", title: "릴리즈 완료", value: revisions.filter((r) => r.status === "RELEASED").length, unit: "건", status: "normal", ...trendFor(revisions.filter((r) => r.status === "RELEASED").length, "건") },
  ];
  const dashboardMenus = [
    { id: "products", label: "제품 목록", caption: "제품 마스터", tone: "purple" as const },
    { id: "revisions", label: "Revision 관리", caption: "개정 이력", tone: "blue" as const },
    { id: "approval", label: "Revision 승인", caption: "결재 진행", tone: "green" as const },
    { id: "release", label: "릴리즈 이력", caption: "배포 관리", tone: "amber" as const },
    { id: "bom", label: "BOM", caption: "구성 전개", tone: "cyan" as const },
    { id: "docs", label: "설계 문서", caption: "도면·사양", tone: "indigo" as const },
  ];

  return (
    <PortalShell>
      <div className="mx-auto max-w-7xl space-y-6">
        <DashboardSection title="주요 KPI" hint="PLM API 4040">
          <DashboardKpiGrid items={dashboardKpis} />
        </DashboardSection>
        <DashboardSection title="메뉴">
          <DashboardMenuGrid items={dashboardMenus} />
        </DashboardSection>
        <header className="page-heading">
          <p className="text-sm font-semibold tracking-[0.22em] text-cyan-300">AX PLATFORM · PLM</p>
          <div className="mt-3 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
            <div>
              <h1 className="text-3xl font-bold">PLM Workbench</h1>
              <p className="mt-2 text-slate-300">기존 제품·Revision API를 업무 흐름으로 검증하는 개발용 화면입니다.</p>
            </div>
            <button className="button secondary" disabled={busy} onClick={checkHealth} type="button">API 상태 {health}</button>
          </div>
        </header>

        <section className="token-panel">
          <label className="label" htmlFor="access-token">역할별 Keycloak Access Token</label>
          <div className="mt-2 flex flex-col gap-3 md:flex-row">
            <input id="access-token" className="input flex-1" onChange={(event) => saveToken(event.target.value)} placeholder="Bearer 접두어 없이 토큰만 입력" type="password" value={token} />
            <button className="button secondary" onClick={() => saveToken("")} type="button">세션 토큰 지우기</button>
          </div>
          <p className="mt-2 text-sm text-amber-100/80">토큰은 이 브라우저 탭 세션에만 보관됩니다. Engineer·Reviewer·Approver 토큰을 상태 전이 단계마다 교체하세요.</p>
        </section>

        <p aria-live="polite" className="notice">{notice}</p>

        <div className="grid gap-6 xl:grid-cols-[1.05fr_0.95fr]">
          <section className="panel">
            <div className="flex items-center justify-between gap-4">
              <h2>제품</h2>
              <button className="button secondary" disabled={busy} onClick={loadProducts} type="button">제품 조회</button>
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
              <input className="input" onChange={(event) => setProductForm({ ...productForm, baseUom: event.target.value })} placeholder="기준 단위" required value={productForm.baseUom} />
              <button className="button sm:col-span-2" disabled={busy} type="submit">Engineer로 제품 생성</button>
            </form>
            <div className="mt-6 max-h-[26rem] space-y-2 overflow-auto pr-1">
              {products.map((product) => (
                <button className={`record ${selectedProduct?.id === product.id ? "selected" : ""}`} key={product.id} onClick={() => loadRevisions(product)} type="button">
                  <span><strong>{product.productCode}</strong><small>{product.productName}</small></span>
                  <span className="badge">{product.productType}</span>
                </button>
              ))}
              {products.length === 0 && <p className="empty">제품 조회를 실행하면 목록이 표시됩니다.</p>}
            </div>
          </section>

          <section className="panel">
            <h2>Revision</h2>
            {selectedProduct ? (
              <>
                <p className="mt-2 text-sm text-slate-300"><strong>{selectedProduct.productCode}</strong> · {selectedProduct.productName}</p>
                <form className="mt-5 flex gap-3" onSubmit={createRevision}>
                  <input className="input flex-1" onChange={(event) => setRevisionCode(event.target.value)} placeholder="Revision 코드" required value={revisionCode} />
                  <button className="button" disabled={busy} type="submit">Revision 생성</button>
                </form>
                <div className="mt-5 max-h-52 space-y-2 overflow-auto pr-1">
                  {revisions.map((revision) => (
                    <button className={`record ${selectedRevision?.id === revision.id ? "selected" : ""}`} key={revision.id} onClick={() => setSelectedRevision(revision)} type="button">
                      <span><strong>Rev. {revision.revisionCode}</strong><small>{revision.createdAt ? new Date(revision.createdAt).toLocaleString("ko-KR") : "생성 시각 없음"}</small></span>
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
      </div>
    </PortalShell>
  );
}
