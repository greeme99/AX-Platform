// PLM Workbench에서 Revision별 EBOM 구성·승인 흐름과 Product Where-used를 조작하는 패널이다.
"use client";

import { FormEvent, useState } from "react";

export type ProductSummary = {
  id: string;
  productCode: string;
  productName: string;
  productType: string;
  productGroup?: string | null;
  baseUom: string;
  status?: string;
};

export type RevisionSummary = {
  id: string;
  productId?: string;
  revisionCode: string;
  status: string;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  createdAt?: string;
};

type StructureLine = {
  id: string;
  sequence: number;
  componentProductId: string;
  componentRevisionId?: string | null;
  quantity: string;
  scrapRate: string;
  note?: string | null;
};

type ProductStructure = {
  id: string;
  parentRevisionId: string;
  structureVersion: string;
  status: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  lines: StructureLine[];
};

type WhereUsedEntry = {
  parentProductId: string;
  parentRevisionId: string;
  structureId: string;
  paths: string[][];
};

type RequestFn = <T>(path: string, init?: RequestInit) => Promise<T>;

type EbomPanelProps = {
  products: ProductSummary[];
  selectedProduct: ProductSummary | null;
  selectedRevision: RevisionSummary | null;
  busy: boolean;
  setBusy: (value: boolean) => void;
  setNotice: (message: string) => void;
  request: RequestFn;
};

export function EbomPanel({
  products,
  selectedProduct,
  selectedRevision,
  busy,
  setBusy,
  setNotice,
  request,
}: EbomPanelProps) {
  const [structures, setStructures] = useState<ProductStructure[]>([]);
  const [selectedStructure, setSelectedStructure] = useState<ProductStructure | null>(null);
  const [whereUsed, setWhereUsed] = useState<WhereUsedEntry[]>([]);
  const [structureVersion, setStructureVersion] = useState("1");
  const [effectiveFrom, setEffectiveFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [componentProductId, setComponentProductId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [scrapRate, setScrapRate] = useState("0");
  const [comment, setComment] = useState("");

  async function loadStructures() {
    if (!selectedRevision) return;
    setBusy(true);
    try {
      const rows = await request<ProductStructure[]>(`revisions/${selectedRevision.id}/structures`);
      setStructures(rows);
      setSelectedStructure(rows[0] ?? null);
      setNotice(`Rev. ${selectedRevision.revisionCode} EBOM ${rows.length}건을 조회했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "EBOM을 조회하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function loadWhereUsed() {
    if (!selectedProduct) return;
    setBusy(true);
    try {
      const rows = await request<WhereUsedEntry[]>(`products/${selectedProduct.id}/where-used`);
      setWhereUsed(rows);
      setNotice(`${selectedProduct.productCode} Where-used ${rows.length}건을 조회했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Where-used를 조회하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function createStructure(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedRevision || !componentProductId) return;
    setBusy(true);
    try {
      const created = await request<ProductStructure>(`revisions/${selectedRevision.id}/structures`, {
        method: "POST",
        body: JSON.stringify({
          structureVersion,
          effectiveFrom,
          lines: [{ sequence: 10, componentProductId, quantity, scrapRate }],
        }),
      });
      setNotice(`EBOM v${created.structureVersion}을 생성했습니다.`);
      await loadStructures();
      setSelectedStructure(created);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "EBOM을 생성하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function transitionStructure(action: "submit" | "review" | "release") {
    if (!selectedStructure) return;
    setBusy(true);
    try {
      const body = action === "submit" ? undefined : JSON.stringify({ comment });
      const updated = await request<ProductStructure>(`structures/${selectedStructure.id}/${action}`, {
        method: "POST",
        body,
      });
      setNotice(`EBOM v${updated.structureVersion}을 ${action} 처리했습니다.`);
      setSelectedStructure(updated);
      await loadStructures();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "EBOM 상태 전이를 처리하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  const productLabel = (id: string) => {
    const found = products.find((p) => p.id === id);
    return found ? `${found.productCode} (${found.productName})` : id;
  };

  return (
    <div className="grid gap-6 xl:grid-cols-[1.15fr_0.85fr]">
      <section className="panel">
        <div className="flex items-center justify-between gap-4">
          <h2>EBOM 구조</h2>
          <button className="button secondary" disabled={!selectedRevision || busy} onClick={loadStructures} type="button">
            EBOM 조회
          </button>
        </div>
        {selectedRevision ? (
          <>
            <p className="mt-2 text-sm text-slate-500">
              대상: <strong>{selectedProduct?.productCode}</strong> · Rev. {selectedRevision.revisionCode} ({selectedRevision.status})
            </p>
            <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={createStructure}>
              <input className="input" onChange={(e) => setStructureVersion(e.target.value)} placeholder="BOM 버전 (예: 1)" required value={structureVersion} />
              <input className="input" onChange={(e) => setEffectiveFrom(e.target.value)} required type="date" value={effectiveFrom} />
              <select className="input sm:col-span-2" onChange={(e) => setComponentProductId(e.target.value)} required value={componentProductId}>
                <option value="">구성 부품(Component Product) 선택</option>
                {products.filter((p) => p.id !== selectedProduct?.id).map((p) => (
                  <option key={p.id} value={p.id}>{p.productCode} · {p.productName}</option>
                ))}
              </select>
              <input className="input" onChange={(e) => setQuantity(e.target.value)} placeholder="수량 (예: 2)" required value={quantity} />
              <input className="input" onChange={(e) => setScrapRate(e.target.value)} placeholder="로스율 (0~1)" required value={scrapRate} />
              <button className="button sm:col-span-2" disabled={busy || !componentProductId} type="submit">
                Engineer로 Draft EBOM 생성
              </button>
            </form>

            <div className="mt-5 space-y-2">
              {structures.map((structure) => (
                <button
                  className={`record ${selectedStructure?.id === structure.id ? "selected" : ""}`}
                  key={structure.id}
                  onClick={() => setSelectedStructure(structure)}
                  type="button"
                >
                  <span>
                    <strong>EBOM v{structure.structureVersion}</strong>
                    <small>라인 {structure.lines.length}건 · 효력 {structure.effectiveFrom.slice(0, 10)}</small>
                  </span>
                  <span className="badge">{structure.status}</span>
                </button>
              ))}
              {structures.length === 0 && <p className="empty">EBOM 조회를 실행하거나 새 Draft EBOM을 생성하세요.</p>}
            </div>

            {selectedStructure && (
              <div className="mt-5 border-t border-slate-200 pt-4">
                <p className="text-sm font-semibold">라인 목록 (v{selectedStructure.structureVersion})</p>
                <div className="mt-2 space-y-1 text-sm">
                  {selectedStructure.lines.map((line) => (
                    <div className="flex items-center justify-between rounded border border-slate-200 px-3 py-2" key={line.id}>
                      <span>#{line.sequence} · {productLabel(line.componentProductId)}</span>
                      <span>수량 {line.quantity} (Scrap {line.scrapRate})</span>
                    </div>
                  ))}
                </div>
                <input className="input mt-3 w-full" onChange={(e) => setComment(e.target.value)} placeholder="EBOM 검토 또는 릴리즈 의견" value={comment} />
                <div className="mt-3 grid gap-2 sm:grid-cols-3">
                  <button className="button secondary" disabled={selectedStructure.status !== "DRAFT" || busy} onClick={() => transitionStructure("submit")} type="button">Engineer 제출</button>
                  <button className="button secondary" disabled={selectedStructure.status !== "IN_REVIEW" || !comment.trim() || busy} onClick={() => transitionStructure("review")} type="button">Reviewer 검토</button>
                  <button className="button" disabled={selectedStructure.status !== "IN_REVIEW" || !comment.trim() || busy} onClick={() => transitionStructure("release")} type="button">Approver 릴리즈</button>
                </div>
              </div>
            )}
          </>
        ) : (
          <p className="empty mt-5">먼저 &apos;제품 관리&apos; 탭에서 제품과 Revision을 선택하세요.</p>
        )}
      </section>

      <section className="panel">
        <div className="flex items-center justify-between gap-4">
          <h2>Where-used (역전개)</h2>
          <button className="button secondary" disabled={!selectedProduct || busy} onClick={loadWhereUsed} type="button">
            역전개 조회
          </button>
        </div>
        {selectedProduct ? (
          <div className="mt-4 space-y-2">
            <p className="text-sm text-slate-500">기준 품목: <strong>{selectedProduct.productCode}</strong> · {selectedProduct.productName}</p>
            {whereUsed.map((entry) => (
              <div className="rounded-lg border border-slate-200 p-3 text-sm" key={entry.structureId}>
                <strong>상위 제품: {productLabel(entry.parentProductId)}</strong>
                <p className="mt-1 text-xs text-slate-500">경로 수: {entry.paths.length}건 · Structure ID: {entry.structureId.slice(0, 8)}…</p>
              </div>
            ))}
            {whereUsed.length === 0 && <p className="empty">역전개 조회 결과가 없거나 아직 조회 전입니다.</p>}
          </div>
        ) : (
          <p className="empty mt-5">제품을 선택하면 상위 사용처를 조회할 수 있습니다.</p>
        )}
      </section>
    </div>
  );
}
