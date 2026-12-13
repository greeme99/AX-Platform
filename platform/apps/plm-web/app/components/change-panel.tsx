// G2-3 Engineering Change(ECR/ECO) 생성·영향분석·승인·전환·Action·완료 워크플로우 패널이다.
"use client";

import { FormEvent, useState } from "react";
import type { ProductSummary, RevisionSummary } from "./ebom-panel";

export type ChangeImpactItem = {
  id: string;
  targetType: string;
  targetId: string;
  impactType: string;
  disposition: string;
  comment?: string | null;
};

export type ChangeActionItem = {
  id: string;
  actionType: string;
  ownerId: string;
  status: string;
  resultRef?: string | null;
};

export type EngineeringChangeRecord = {
  id: string;
  changeNo: string;
  type: "ECR" | "ECO";
  status: string;
  title: string;
  reason: string;
  priority: string;
  requestedBy: string;
  approvedBy?: string | null;
  parentEcrId?: string | null;
  impacts: ChangeImpactItem[];
  actions: ChangeActionItem[];
  createdAt?: string;
};

type RequestFn = <T>(path: string, init?: RequestInit) => Promise<T>;

type ChangePanelProps = {
  products: ProductSummary[];
  selectedProduct: ProductSummary | null;
  selectedRevision: RevisionSummary | null;
  changes: EngineeringChangeRecord[];
  setChanges: (rows: EngineeringChangeRecord[]) => void;
  busy: boolean;
  setBusy: (value: boolean) => void;
  setNotice: (message: string) => void;
  request: RequestFn;
};

export function ChangePanel({
  products,
  selectedProduct,
  selectedRevision,
  changes,
  setChanges,
  busy,
  setBusy,
  setNotice,
  request,
}: ChangePanelProps) {
  const [selected, setSelected] = useState<EngineeringChangeRecord | null>(null);
  const [typeFilter, setTypeFilter] = useState("");
  const [title, setTitle] = useState("");
  const [reason, setReason] = useState("");
  const [priority, setPriority] = useState("HIGH");
  const [impactTargetType, setImpactTargetType] = useState("PRODUCT");
  const [impactTargetId, setImpactTargetId] = useState("");
  const [impactType, setImpactType] = useState("FUNCTION");
  const [disposition, setDisposition] = useState("CHANGE_REQUIRED");
  const [actionType, setActionType] = useState("CREATE_REVISION");
  const [actionOwner, setActionOwner] = useState("plm-engineer");
  const [decisionNote, setDecisionNote] = useState("");
  const [releaseRevisionId, setReleaseRevisionId] = useState("");

  async function loadChanges() {
    setBusy(true);
    try {
      const query = typeFilter ? `?type=${encodeURIComponent(typeFilter)}` : "";
      const rows = await request<EngineeringChangeRecord[]>(`engineering-changes${query}`);
      setChanges(rows);
      if (selected) {
        const refreshed = rows.find((row) => row.id === selected.id) ?? null;
        setSelected(refreshed);
      }
      setNotice(`설계변경(ECR/ECO) ${rows.length}건을 조회했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "설계변경 목록을 조회하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function createEcr(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const created = await request<EngineeringChangeRecord>("engineering-changes", {
        method: "POST",
        body: JSON.stringify({ type: "ECR", title, reason, priority }),
      });
      setTitle("");
      setReason("");
      setSelected(created);
      setNotice(`${created.changeNo} ECR을 생성했습니다.`);
      await loadChanges();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "ECR을 생성하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function addImpact(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const resolvedTarget = impactTargetId.trim() || selectedProduct?.id || "";
    if (!resolvedTarget) return;
    setBusy(true);
    try {
      await request<ChangeImpactItem>(`engineering-changes/${selected.id}/impacts`, {
        method: "POST",
        body: JSON.stringify({ targetType: impactTargetType, targetId: resolvedTarget, impactType, disposition }),
      });
      setNotice(`${selected.changeNo}에 영향대상 Snapshot을 등록했습니다.`);
      const refreshed = await request<EngineeringChangeRecord>(`engineering-changes/${selected.id}`);
      setSelected(refreshed);
      await loadChanges();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "영향대상 등록에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function addAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setBusy(true);
    try {
      await request<ChangeActionItem>(`engineering-changes/${selected.id}/actions`, {
        method: "POST",
        body: JSON.stringify({ actionType, ownerId: actionOwner }),
      });
      setNotice(`${selected.changeNo}에 시행 Action을 추가했습니다.`);
      const refreshed = await request<EngineeringChangeRecord>(`engineering-changes/${selected.id}`);
      setSelected(refreshed);
      await loadChanges();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Action 추가에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function completeAction(actionId: string) {
    if (!selected) return;
    setBusy(true);
    try {
      await request<ChangeActionItem>(`engineering-changes/${selected.id}/actions/${actionId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "COMPLETED" }),
      });
      setNotice("ECO 시행 Action을 완료 처리했습니다.");
      const refreshed = await request<EngineeringChangeRecord>(`engineering-changes/${selected.id}`);
      setSelected(refreshed);
      await loadChanges();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Action 완료 처리에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function runTransition(action: "submit" | "approve" | "reject" | "convert-to-eco" | "start" | "complete") {
    if (!selected) return;
    setBusy(true);
    try {
      let body: string | undefined;
      if (action === "approve") body = JSON.stringify({ comment: decisionNote });
      if (action === "reject") body = JSON.stringify({ reason: decisionNote });
      if (action === "complete") {
        const revId = releaseRevisionId.trim() || selectedRevision?.id || "";
        body = JSON.stringify({ comment: decisionNote, releaseRevisionIds: [revId] });
      }
      const updated = await request<EngineeringChangeRecord>(`engineering-changes/${selected.id}/${action}`, {
        method: "POST",
        body,
      });
      setSelected(updated);
      setNotice(`${updated.changeNo} → ${updated.status} 처리 완료.`);
      await loadChanges();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : `${action} 처리에 실패했습니다.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[0.95fr_1.05fr]">
      <section className="panel">
        <div className="flex items-center justify-between gap-3">
          <h2>설계변경 (ECR / ECO)</h2>
          <div className="flex gap-2">
            <select className="input" onChange={(e) => setTypeFilter(e.target.value)} value={typeFilter}>
              <option value="">전체</option>
              <option value="ECR">ECR</option>
              <option value="ECO">ECO</option>
            </select>
            <button className="button secondary" disabled={busy} onClick={loadChanges} type="button">조회</button>
          </div>
        </div>

        <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={createEcr}>
          <input className="input sm:col-span-2" onChange={(e) => setTitle(e.target.value)} placeholder="변경 제목 (예: 제어보드 Rev.B 설계변경)" required value={title} />
          <input className="input" onChange={(e) => setReason(e.target.value)} placeholder="변경 사유" required value={reason} />
          <select className="input" onChange={(e) => setPriority(e.target.value)} value={priority}>
            <option value="LOW">LOW</option>
            <option value="MEDIUM">MEDIUM</option>
            <option value="HIGH">HIGH</option>
            <option value="CRITICAL">CRITICAL</option>
          </select>
          <button className="button sm:col-span-2" disabled={busy} type="submit">Engineer로 ECR 생성</button>
        </form>

        <div className="mt-5 max-h-[26rem] space-y-2 overflow-auto pr-1">
          {changes.map((change) => (
            <button
              className={`record ${selected?.id === change.id ? "selected" : ""}`}
              key={change.id}
              onClick={() => setSelected(change)}
              type="button"
            >
              <span>
                <strong>{change.changeNo} · {change.title}</strong>
                <small>{change.type} · 우선순위 {change.priority} · 영향 {change.impacts.length} · Action {change.actions.length}</small>
              </span>
              <span className="badge">{change.status}</span>
            </button>
          ))}
          {changes.length === 0 && <p className="empty">조회를 실행하거나 새 ECR을 생성하세요.</p>}
        </div>
      </section>

      <section className="panel">
        <h2>변경 상세 및 승인 흐름</h2>
        {selected ? (
          <div className="mt-3 space-y-4">
            <div className="rounded-lg border border-slate-200 p-3 text-sm">
              <div className="flex items-center justify-between">
                <strong>{selected.changeNo} ({selected.type})</strong>
                <span className="badge">{selected.status}</span>
              </div>
              <p className="mt-1">{selected.title} — {selected.reason}</p>
              <p className="mt-1 text-xs text-slate-500">요청자: {selected.requestedBy} {selected.approvedBy ? `· 승인자: ${selected.approvedBy}` : ""}</p>
            </div>

            <div className="border-t border-slate-200 pt-3">
              <p className="text-sm font-semibold">영향대상 Snapshot ({selected.impacts.length}건)</p>
              <form className="mt-2 grid gap-2 sm:grid-cols-2" onSubmit={addImpact}>
                <select className="input" onChange={(e) => setImpactTargetType(e.target.value)} value={impactTargetType}>
                  <option value="PRODUCT">PRODUCT</option>
                  <option value="REVISION">REVISION</option>
                  <option value="STRUCTURE">STRUCTURE</option>
                  <option value="EXTERNAL_REF">EXTERNAL_REF</option>
                </select>
                <select className="input" onChange={(e) => setImpactTargetId(e.target.value)} value={impactTargetId}>
                  <option value="">대상 선택 (또는 현재 선택 제품)</option>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.productCode} ({p.id.slice(0, 8)})</option>)}
                </select>
                <select className="input" onChange={(e) => setImpactType(e.target.value)} value={impactType}>
                  <option value="FUNCTION">FUNCTION</option>
                  <option value="QUALITY">QUALITY</option>
                  <option value="MANUFACTURING">MANUFACTURING</option>
                  <option value="COST">COST</option>
                  <option value="COMPLIANCE">COMPLIANCE</option>
                </select>
                <select className="input" onChange={(e) => setDisposition(e.target.value)} value={disposition}>
                  <option value="CHANGE_REQUIRED">CHANGE_REQUIRED</option>
                  <option value="REVIEW_REQUIRED">REVIEW_REQUIRED</option>
                  <option value="NO_IMPACT">NO_IMPACT</option>
                </select>
                <button className="button secondary sm:col-span-2" disabled={busy} type="submit">영향대상 추가</button>
              </form>
              <div className="mt-2 space-y-1 text-xs">
                {selected.impacts.map((imp) => (
                  <div className="flex justify-between rounded border border-slate-200 px-2.5 py-1.5" key={imp.id}>
                    <span>{imp.targetType} · {imp.targetId.slice(0, 12)}</span>
                    <span>{imp.impactType} / {imp.disposition}</span>
                  </div>
                ))}
              </div>
            </div>

            {selected.type === "ECO" && (
              <div className="border-t border-slate-200 pt-3">
                <p className="text-sm font-semibold">ECO 시행 Action ({selected.actions.length}건)</p>
                <form className="mt-2 grid gap-2 sm:grid-cols-3" onSubmit={addAction}>
                  <select className="input" onChange={(e) => setActionType(e.target.value)} value={actionType}>
                    <option value="CREATE_REVISION">CREATE_REVISION</option>
                    <option value="UPDATE_EBOM">UPDATE_EBOM</option>
                    <option value="UPDATE_DOCUMENT">UPDATE_DOCUMENT</option>
                    <option value="REQUEST_EXTERNAL_REVIEW">REQUEST_EXTERNAL_REVIEW</option>
                  </select>
                  <input className="input" onChange={(e) => setActionOwner(e.target.value)} placeholder="담당자 ID" required value={actionOwner} />
                  <button className="button secondary" disabled={busy} type="submit">Action 추가</button>
                </form>
                <div className="mt-2 space-y-1 text-xs">
                  {selected.actions.map((act) => (
                    <div className="flex items-center justify-between rounded border border-slate-200 px-2.5 py-1.5" key={act.id}>
                      <span>{act.actionType} ({act.ownerId}) · <strong>{act.status}</strong></span>
                      {act.status !== "COMPLETED" && (
                        <button className="button secondary" disabled={busy} onClick={() => completeAction(act.id)} type="button">완료</button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="border-t border-slate-200 pt-3">
              <input className="input w-full" onChange={(e) => setDecisionNote(e.target.value)} placeholder="승인 / 반려 / ECO 완료 의견" value={decisionNote} />
              {selected.type === "ECO" && selected.status === "IN_IMPLEMENTATION" && (
                <input
                  className="input mt-2 w-full"
                  onChange={(e) => setReleaseRevisionId(e.target.value)}
                  placeholder={`릴리즈 대상 Revision UUID (비우면 선택 Revision: ${selectedRevision?.id ?? "없음"})`}
                  value={releaseRevisionId}
                />
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button className="button secondary" disabled={selected.status !== "DRAFT" || busy} onClick={() => runTransition("submit")} type="button">Engineer 제출</button>
                <button className="button" disabled={!["SUBMITTED", "IMPACT_ANALYSIS"].includes(selected.status) || !decisionNote.trim() || busy} onClick={() => runTransition("approve")} type="button">Approver 승인</button>
                <button className="button secondary" disabled={!["SUBMITTED", "IMPACT_ANALYSIS"].includes(selected.status) || !decisionNote.trim() || busy} onClick={() => runTransition("reject")} type="button">Approver 반려</button>
                {selected.type === "ECR" && (
                  <button className="button" disabled={selected.status !== "APPROVED" || busy} onClick={() => runTransition("convert-to-eco")} type="button">ECO 전환</button>
                )}
                {selected.type === "ECO" && (
                  <>
                    <button className="button secondary" disabled={selected.status !== "APPROVED" || busy} onClick={() => runTransition("start")} type="button">시행 시작</button>
                    <button className="button" disabled={selected.status !== "IN_IMPLEMENTATION" || !decisionNote.trim() || busy} onClick={() => runTransition("complete")} type="button">ECO 완료·릴리즈</button>
                  </>
                )}
              </div>
            </div>
          </div>
        ) : (
          <p className="empty mt-5">왼쪽에서 ECR 또는 ECO를 선택하세요.</p>
        )}
      </section>
    </div>
  );
}
