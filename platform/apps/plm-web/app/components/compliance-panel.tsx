// R1.2 RoHS/REACH 환경규제 EBOM 롤업 및 R1.3 EOL·공용부품 탐색 패널이다.
"use client";

import { FormEvent, useState } from "react";
import type { ProductSummary, RevisionSummary } from "./ebom-panel";

type ComplianceRecord = {
  id: string;
  productId: string;
  rohsStatus: "COMPLIANT" | "NON_COMPLIANT" | "EXEMPT" | "UNKNOWN";
  reachStatus: "COMPLIANT" | "NON_COMPLIANT" | "EXEMPT" | "UNKNOWN";
  certificateRef?: string | null;
  certificateExpiresAt?: string | null;
  lifecycleRisk: "ACTIVE" | "NRND" | "LTB" | "EOL";
  eolDate?: string | null;
  replacementProductId?: string | null;
};

type RollupReport = {
  revisionId: string;
  productId: string;
  componentCount: number;
  overallRohs: string;
  overallReach: string;
  overallLifecycleRisk: string;
  flaggedComponents: {
    productId: string;
    rohsStatus: string;
    reachStatus: string;
    lifecycleRisk: string;
    replacementProductId: string | null;
  }[];
};

type CommonPart = {
  id: string;
  productCode: string;
  productName: string;
  productGroup: string | null;
  status: string;
  rohsStatus: string;
  lifecycleRisk: string;
};

type RequestFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export function CompliancePanel({
  products,
  selectedProduct,
  selectedRevision,
  busy,
  setBusy,
  setNotice,
  request,
}: {
  products: ProductSummary[];
  selectedProduct: ProductSummary | null;
  selectedRevision: RevisionSummary | null;
  busy: boolean;
  setBusy: (value: boolean) => void;
  setNotice: (message: string) => void;
  request: RequestFn;
}) {
  const [rohsStatus, setRohsStatus] = useState<ComplianceRecord["rohsStatus"]>("COMPLIANT");
  const [reachStatus, setReachStatus] = useState<ComplianceRecord["reachStatus"]>("COMPLIANT");
  const [lifecycleRisk, setLifecycleRisk] = useState<ComplianceRecord["lifecycleRisk"]>("ACTIVE");
  const [certificateRef, setCertificateRef] = useState("");
  const [replacementProductId, setReplacementProductId] = useState("");
  const [rollup, setRollup] = useState<RollupReport | null>(null);
  const [commonParts, setCommonParts] = useState<CommonPart[]>([]);

  async function loadCompliance() {
    if (!selectedProduct) return;
    setBusy(true);
    try {
      const rec = await request<ComplianceRecord | null>(`products/${selectedProduct.id}/compliance`);
      if (rec) {
        setRohsStatus(rec.rohsStatus);
        setReachStatus(rec.reachStatus);
        setLifecycleRisk(rec.lifecycleRisk);
        setCertificateRef(rec.certificateRef ?? "");
        setReplacementProductId(rec.replacementProductId ?? "");
      }
      setNotice(`${selectedProduct.productCode} 환경규제·EOL 정보를 조회했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "규제 정보를 조회하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function saveCompliance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProduct) return;
    setBusy(true);
    try {
      await request<ComplianceRecord>(`products/${selectedProduct.id}/compliance`, {
        method: "PUT",
        body: JSON.stringify({
          rohsStatus,
          reachStatus,
          lifecycleRisk,
          certificateRef: certificateRef.trim() || undefined,
          replacementProductId: replacementProductId || undefined,
        }),
      });
      setNotice(`${selectedProduct.productCode} 규제·EOL 상태를 저장했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "규제 정보 저장에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function runRollup() {
    if (!selectedRevision) return;
    setBusy(true);
    try {
      const report = await request<RollupReport>(`revisions/${selectedRevision.id}/compliance-rollup`);
      setRollup(report);
      setNotice(`EBOM 롤업 완료: RoHS=${report.overallRohs}, 위험=${report.overallLifecycleRisk}, 경고=${report.flaggedComponents.length}건`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "EBOM 규제 롤업에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function loadCommonParts() {
    if (!selectedProduct) return;
    setBusy(true);
    try {
      const rows = await request<CommonPart[]>(`products/${selectedProduct.id}/common-parts`);
      setCommonParts(rows);
      setNotice(`공용·대체 후보 부품 ${rows.length}건을 찾았습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "공용부품 탐색에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <section className="panel">
        <div className="flex items-center justify-between gap-3">
          <h2>환경규제 (RoHS / REACH) &amp; EOL</h2>
          <button className="button secondary" disabled={!selectedProduct || busy} onClick={loadCompliance} type="button">조회</button>
        </div>
        {selectedProduct ? (
          <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={saveCompliance}>
            <p className="text-sm text-slate-500 sm:col-span-2">대상 제품: <strong>{selectedProduct.productCode}</strong> · {selectedProduct.productName}</p>
            <label className="text-sm">RoHS
              <select className="input mt-1 w-full" onChange={(e) => setRohsStatus(e.target.value as ComplianceRecord["rohsStatus"])} value={rohsStatus}>
                <option value="COMPLIANT">COMPLIANT</option>
                <option value="NON_COMPLIANT">NON_COMPLIANT</option>
                <option value="EXEMPT">EXEMPT</option>
                <option value="UNKNOWN">UNKNOWN</option>
              </select>
            </label>
            <label className="text-sm">REACH
              <select className="input mt-1 w-full" onChange={(e) => setReachStatus(e.target.value as ComplianceRecord["reachStatus"])} value={reachStatus}>
                <option value="COMPLIANT">COMPLIANT</option>
                <option value="NON_COMPLIANT">NON_COMPLIANT</option>
                <option value="EXEMPT">EXEMPT</option>
                <option value="UNKNOWN">UNKNOWN</option>
              </select>
            </label>
            <label className="text-sm">수명 위험 (EOL)
              <select className="input mt-1 w-full" onChange={(e) => setLifecycleRisk(e.target.value as ComplianceRecord["lifecycleRisk"])} value={lifecycleRisk}>
                <option value="ACTIVE">ACTIVE</option>
                <option value="NRND">NRND (신규설계 비권장)</option>
                <option value="LTB">LTB (최종구매)</option>
                <option value="EOL">EOL (단종)</option>
              </select>
            </label>
            <label className="text-sm">성적서 참조
              <input className="input mt-1 w-full" onChange={(e) => setCertificateRef(e.target.value)} placeholder="CERT-ROHS-2026" value={certificateRef} />
            </label>
            <label className="text-sm sm:col-span-2">대체 부품 (EOL 시)
              <select className="input mt-1 w-full" onChange={(e) => setReplacementProductId(e.target.value)} value={replacementProductId}>
                <option value="">지정 안 함</option>
                {products.filter((p) => p.id !== selectedProduct.id).map((p) => (
                  <option key={p.id} value={p.id}>{p.productCode} · {p.productName}</option>
                ))}
              </select>
            </label>
            <button className="button sm:col-span-2" disabled={busy} type="submit">Engineer로 규제·EOL 저장</button>
          </form>
        ) : <p className="empty mt-4">먼저 &apos;제품·Revision&apos; 탭에서 제품을 선택하세요.</p>}
      </section>

      <section className="panel space-y-5">
        <div>
          <div className="flex items-center justify-between gap-3">
            <h2>EBOM 자동 롤업 판정</h2>
            <button className="button secondary" disabled={!selectedRevision || busy} onClick={runRollup} type="button">롤업 실행</button>
          </div>
          {rollup ? (
            <div className="mt-3 rounded-lg border border-slate-200 p-3 text-sm">
              <p>하위 구성품 {rollup.componentCount}개 기준: <strong>RoHS {rollup.overallRohs}</strong> · <strong>REACH {rollup.overallReach}</strong> · <strong>위험 {rollup.overallLifecycleRisk}</strong></p>
              <p className="mt-1 text-xs text-slate-500">경고 구성품: {rollup.flaggedComponents.length}건</p>
            </div>
          ) : <p className="empty mt-2">Revision을 선택하고 롤업을 실행하면 하위 EBOM 규제·EOL 상태를 자동 집계합니다.</p>}
        </div>

        <div className="border-t border-slate-200 pt-4">
          <div className="flex items-center justify-between gap-3">
            <h2>공용부품 탐색 (R1.3)</h2>
            <button className="button secondary" disabled={!selectedProduct || busy} onClick={loadCommonParts} type="button">탐색</button>
          </div>
          <div className="mt-3 space-y-2 text-sm">
            {commonParts.map((part) => (
              <div className="flex items-center justify-between rounded border border-slate-200 px-3 py-2" key={part.id}>
                <span><strong>{part.productCode}</strong> · {part.productName}</span>
                <span className="badge">{part.rohsStatus} / {part.lifecycleRisk}</span>
              </div>
            ))}
            {commonParts.length === 0 && <p className="empty">동일 유형·제품군의 활성 공용부품 후보가 여기에 표시됩니다.</p>}
          </div>
        </div>
      </section>
    </div>
  );
}
