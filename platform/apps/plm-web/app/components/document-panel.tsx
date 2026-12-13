// G2-4 Engineering Document 메타데이터 및 QMS R4 리비전 특별특성(CC/SC/KPC) 패널이다.
"use client";

import { FormEvent, useState } from "react";
import type { ProductSummary, RevisionSummary } from "./ebom-panel";

type EngineeringDoc = {
  id: string;
  documentNo: string;
  revision: string;
  title: string;
  storageUri: string;
  checksum: string;
  status: string;
  productId?: string | null;
  revisionId?: string | null;
};

type SpecialChar = {
  id: string;
  code: string;
  name: string;
  category: "CC" | "SC" | "KPC";
  nominalValue?: string | null;
  lowerLimit?: string | null;
  upperLimit?: string | null;
  unit?: string | null;
  drawingRef?: string | null;
};

type RequestFn = <T>(path: string, init?: RequestInit) => Promise<T>;

export function DocumentPanel({
  selectedProduct,
  selectedRevision,
  busy,
  setBusy,
  setNotice,
  request,
}: {
  selectedProduct: ProductSummary | null;
  selectedRevision: RevisionSummary | null;
  busy: boolean;
  setBusy: (value: boolean) => void;
  setNotice: (message: string) => void;
  request: RequestFn;
}) {
  const [docs, setDocs] = useState<EngineeringDoc[]>([]);
  const [selectedDoc, setSelectedDoc] = useState<EngineeringDoc | null>(null);
  const [docNo, setDocNo] = useState("");
  const [docRev, setDocRev] = useState("A");
  const [docTitle, setDocTitle] = useState("");
  const [storageUri, setStorageUri] = useState("https://vault.ax.local/drawings/dwg-001.pdf");
  const [checksum, setChecksum] = useState("0".repeat(64));
  const [releaseComment, setReleaseComment] = useState("");

  const [chars, setChars] = useState<SpecialChar[]>([]);
  const [charCode, setCharCode] = useState("CC-01");
  const [charName, setCharName] = useState("");
  const [category, setCategory] = useState<"CC" | "SC" | "KPC">("CC");
  const [nominalValue, setNominalValue] = useState("");
  const [lowerLimit, setLowerLimit] = useState("");
  const [upperLimit, setUpperLimit] = useState("");
  const [unit, setUnit] = useState("mm");

  async function loadDocs() {
    setBusy(true);
    try {
      const qs = selectedProduct ? `?productId=${selectedProduct.id}` : "";
      const rows = await request<EngineeringDoc[]>(`engineering-documents${qs}`);
      setDocs(rows);
      setNotice(`설계문서 ${rows.length}건을 조회했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "설계문서를 조회하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function createDoc(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const created = await request<EngineeringDoc>("engineering-documents", {
        method: "POST",
        body: JSON.stringify({
          documentNo: docNo,
          revision: docRev,
          title: docTitle,
          storageUri,
          checksum,
          productId: selectedProduct?.id,
          revisionId: selectedRevision?.id,
        }),
      });
      setDocNo("");
      setDocTitle("");
      setSelectedDoc(created);
      setNotice(`${created.documentNo} Rev.${created.revision} 문서를 등록했습니다.`);
      await loadDocs();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "문서 등록에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function releaseDoc() {
    if (!selectedDoc) return;
    setBusy(true);
    try {
      const updated = await request<EngineeringDoc>(`engineering-documents/${selectedDoc.id}/release`, {
        method: "POST",
        body: JSON.stringify({ comment: releaseComment }),
      });
      setSelectedDoc(updated);
      setNotice(`${updated.documentNo} 문서를 RELEASED 처리했습니다.`);
      await loadDocs();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "문서 릴리즈에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function loadChars() {
    if (!selectedRevision) return;
    setBusy(true);
    try {
      const rows = await request<SpecialChar[]>(`revisions/${selectedRevision.id}/characteristics`);
      setChars(rows);
      setNotice(`특별특성 ${rows.length}건을 조회했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "특별특성을 조회하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function addChar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedRevision) return;
    setBusy(true);
    try {
      await request<SpecialChar>(`revisions/${selectedRevision.id}/characteristics`, {
        method: "POST",
        body: JSON.stringify({
          code: charCode,
          name: charName,
          category,
          nominalValue: nominalValue || undefined,
          lowerLimit: lowerLimit || undefined,
          upperLimit: upperLimit || undefined,
          unit: unit || undefined,
        }),
      });
      setCharName("");
      setNotice(`특별특성 ${charCode}을 등록했습니다.`);
      await loadChars();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "특별특성 등록에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <section className="panel">
        <div className="flex items-center justify-between gap-3">
          <h2>설계 문서 (Engineering Document)</h2>
          <button className="button secondary" disabled={busy} onClick={loadDocs} type="button">조회</button>
        </div>
        <form className="mt-4 grid gap-2 sm:grid-cols-2" onSubmit={createDoc}>
          <input className="input" onChange={(e) => setDocNo(e.target.value)} placeholder="문서번호 (예: DWG-100)" required value={docNo} />
          <input className="input" onChange={(e) => setDocRev(e.target.value)} placeholder="Rev" required value={docRev} />
          <input className="input sm:col-span-2" onChange={(e) => setDocTitle(e.target.value)} placeholder="문서 제목" required value={docTitle} />
          <input className="input sm:col-span-2" onChange={(e) => setStorageUri(e.target.value)} placeholder="외부 저장소 URI" required value={storageUri} />
          <input className="input sm:col-span-2" onChange={(e) => setChecksum(e.target.value)} placeholder="SHA-256 (64 hex)" required value={checksum} />
          <button className="button sm:col-span-2" disabled={busy} type="submit">Engineer로 문서 등록</button>
        </form>
        <div className="mt-4 space-y-2">
          {docs.map((doc) => (
            <button className={`record ${selectedDoc?.id === doc.id ? "selected" : ""}`} key={doc.id} onClick={() => setSelectedDoc(doc)} type="button">
              <span><strong>{doc.documentNo} Rev.{doc.revision}</strong><small>{doc.title}</small></span>
              <span className="badge">{doc.status}</span>
            </button>
          ))}
          {docs.length === 0 && <p className="empty">조회 버튼을 눌러 설계문서 목록을 확인하세요.</p>}
        </div>
        {selectedDoc && selectedDoc.status !== "RELEASED" && (
          <div className="mt-4 flex gap-2 border-t border-slate-200 pt-3">
            <input className="input flex-1" onChange={(e) => setReleaseComment(e.target.value)} placeholder="Approver 릴리즈 의견" value={releaseComment} />
            <button className="button" disabled={busy || !releaseComment.trim()} onClick={releaseDoc} type="button">문서 릴리즈</button>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="flex items-center justify-between gap-3">
          <h2>특별특성 (CC / SC / KPC · QMS R4)</h2>
          <button className="button secondary" disabled={!selectedRevision || busy} onClick={loadChars} type="button">조회</button>
        </div>
        {selectedRevision ? (
          <>
            <p className="mt-2 text-sm text-slate-500">대상 Revision: Rev.{selectedRevision.revisionCode} ({selectedRevision.status})</p>
            <form className="mt-4 grid gap-2 sm:grid-cols-3" onSubmit={addChar}>
              <input className="input" onChange={(e) => setCharCode(e.target.value)} placeholder="코드 (CC-01)" required value={charCode} />
              <select className="input" onChange={(e) => setCategory(e.target.value as "CC" | "SC" | "KPC")} value={category}>
                <option value="CC">CC (Critical)</option>
                <option value="SC">SC (Significant)</option>
                <option value="KPC">KPC (Key Product)</option>
              </select>
              <input className="input" onChange={(e) => setUnit(e.target.value)} placeholder="단위" value={unit} />
              <input className="input sm:col-span-3" onChange={(e) => setCharName(e.target.value)} placeholder="특성명 (예: PCB 두께)" required value={charName} />
              <input className="input" onChange={(e) => setNominalValue(e.target.value)} placeholder="공칭값" value={nominalValue} />
              <input className="input" onChange={(e) => setLowerLimit(e.target.value)} placeholder="하한(LSL)" value={lowerLimit} />
              <input className="input" onChange={(e) => setUpperLimit(e.target.value)} placeholder="상한(USL)" value={upperLimit} />
              <button className="button sm:col-span-3" disabled={busy || selectedRevision.status !== "DRAFT"} type="submit">DRAFT Revision에 특성 추가</button>
            </form>
            <div className="mt-4 space-y-2 text-sm">
              {chars.map((c) => (
                <div className="flex items-center justify-between rounded border border-slate-200 px-3 py-2" key={c.id}>
                  <span><strong>[{c.category}] {c.code}</strong> · {c.name}</span>
                  <span>{c.nominalValue ?? "-"} ({c.lowerLimit ?? "-"} ~ {c.upperLimit ?? "-"} {c.unit ?? ""})</span>
                </div>
              ))}
              {chars.length === 0 && <p className="empty">등록된 특별특성이 없습니다.</p>}
            </div>
          </>
        ) : <p className="empty mt-5">먼저 &apos;제품·Revision&apos; 탭에서 Revision을 선택하세요.</p>}
      </section>
    </div>
  );
}
