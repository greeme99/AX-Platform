// QMS 검사기준 승인과 품질 현황을 기존 API 경계 안에서 보여주는 Workbench다.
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
import { GuideMenu } from "./GuideMenu";

type Specification = { id: string; code: string; revision: string; inspectionType: string; status: string; version: number; reviewedBy?: string | null };
type InspectionLot = { id: string; lotNo?: string | null; inspectionType: string; status: string; decision?: string | null };
type Nonconformance = { id: string; sourceType: string; severity: string; status: string; description: string };
type Capa = { id: string; title: string; status: string; dueDate: string };
type Health = { status?: string; service?: string };
type ApiError = { detail?: string; message?: string | string[]; error?: string };

function problem(value: unknown) {
  if (typeof value === "object" && value !== null) {
    const error = value as ApiError;
    if (error.detail) return error.detail;
    if (Array.isArray(error.message)) return error.message.join(", ");
    if (error.message) return error.message;
    if (error.error) return error.error;
  }
  return "요청을 처리하지 못했습니다.";
}

function PortalShell({ children }: { children: ReactNode }) {
  return <main className="mes-shell">
    <header className="mes-header"><div className="mes-brand"><strong>AX-QMS</strong><span>QMS HQ</span></div><div className="mes-tools"><span className="mes-search">⌕ 검사기준, Lot, NCR 검색</span><GuideMenu /><span className="mes-user">● QMS 관리자</span></div></header>
    <nav className="mes-nav" aria-label="QMS 업무 메뉴"><span title="홈"><svg className="ax-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></span><span>☆ MY</span><div className="mes-nav-divider" /><span className="active">검사 기준</span><span>검사 Lot</span><span>NCR</span><span>CAPA</span><span>품질 이력</span><span>품질 분석</span></nav>
    <div className="mes-layout"><aside className="mes-sidebar"><div className="mes-sidebar-head"><strong>검사 기준</strong><small>3개 그룹 · 5개 메뉴</small></div><section><h2>품질 기준</h2><span>• 검사기준</span><span>• Inspection Lot</span></section><section><h2>품질 개선</h2><span>• NCR</span><span>• CAPA</span></section><section><h2>Traceability</h2><span>• 품질 이력</span></section></aside><div className="mes-content">{children}</div></div>
  </main>;
}

export function QmsWorkbench() {
  const [token, setToken] = useState("");
  const [health, setHealth] = useState("확인 전");
  const [notice, setNotice] = useState("QMS API 4070 연결과 역할별 토큰을 확인하세요.");
  const [specifications, setSpecifications] = useState<Specification[]>([]);
  const [lots, setLots] = useState<InspectionLot[]>([]);
  const [ncrs, setNcrs] = useState<Nonconformance[]>([]);
  const [capas, setCapas] = useState<Capa[]>([]);
  const [code, setCode] = useState("");
  const [revision, setRevision] = useState("A");
  const [inspectionType, setInspectionType] = useState("INCOMING");
  const [characteristicCode, setCharacteristicCode] = useState("");
  const [characteristicName, setCharacteristicName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => setToken(sessionStorage.getItem("qms-workbench-access-token") ?? ""), []);

  async function request<T>(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (token) headers.set("authorization", `Bearer ${token}`);
    if (init.body) headers.set("content-type", "application/json");
    if (init.method && init.method !== "GET") headers.set("idempotency-key", crypto.randomUUID());
    const response = await fetch(`/api/qms/${path}`, { ...init, headers, cache: "no-store" });
    const body = (await response.json().catch(() => ({}))) as unknown;
    if (!response.ok) throw new Error(problem(body));
    return body as T;
  }

  function saveToken(value: string) { setToken(value); sessionStorage.setItem("qms-workbench-access-token", value); }

  async function refresh() {
    setBusy(true);
    try {
      const [specRows, lotRows, ncrRows, capaRows] = await Promise.all([
        request<Specification[]>("inspection-specifications"), request<InspectionLot[]>("inspection-lots"), request<Nonconformance[]>("nonconformances"), request<Capa[]>("capas"),
      ]);
      setSpecifications(specRows); setLots(lotRows); setNcrs(ncrRows); setCapas(capaRows);
      setNotice(`검사기준 ${specRows.length}건, Lot ${lotRows.length}건, NCR ${ncrRows.length}건, CAPA ${capaRows.length}건을 조회했습니다.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "QMS 데이터를 조회하지 못했습니다."); }
    finally { setBusy(false); }
  }

  async function checkHealth() {
    setBusy(true);
    try {
      const value = await request<Health>("health");
      setHealth(value.status ?? "응답 수신"); setNotice(`${value.service ?? "QMS"} 준비 상태를 확인했습니다.`);
    } catch (error) { setHealth("연결 실패"); setNotice(error instanceof Error ? error.message : "QMS API에 연결할 수 없습니다."); }
    finally { setBusy(false); }
  }

  async function createSpecification(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true);
    try {
      const created = await request<Specification>("inspection-specifications", { method: "POST", body: JSON.stringify({ code, revision, inspectionType, effectiveFrom: new Date().toISOString(), characteristics: [{ code: characteristicCode, name: characteristicName, valueType: "TEXT", required: true }] }) });
      setCode(""); setCharacteristicCode(""); setCharacteristicName(""); setNotice(`${created.code} Rev.${created.revision} 검사기준을 생성했습니다.`); await refresh();
    } catch (error) { setNotice(error instanceof Error ? error.message : "검사기준을 생성하지 못했습니다."); }
    finally { setBusy(false); }
  }

  async function transition(specification: Specification, action: "submit" | "review" | "activate") {
    setBusy(true);
    try {
      const body = action === "review" ? { result: "APPROVED", comment: "Workbench review" } : action === "activate" ? { comment: "Workbench approval" } : undefined;
      const updated = await request<Specification>(`inspection-specifications/${specification.id}/${action}`, { method: "POST", headers: { "if-match-version": String(specification.version) }, body: body ? JSON.stringify(body) : undefined });
      setNotice(`${updated.code}을 ${updated.status} 상태로 전환했습니다. 다음 역할 토큰으로 바꿔 계속하세요.`); await refresh();
    } catch (error) { setNotice(error instanceof Error ? error.message : "상태를 전환하지 못했습니다."); }
    finally { setBusy(false); }
  }

  // 전사 대시보드 룩앤필 통일 (2026-07-31). SSOT는 app/components/ax-dashboard.tsx.
  const dashboardKpis: DashboardKpi[] = [
    { id: "specs", title: "검사기준", value: specifications.length, unit: "건", status: "normal", ...trendFor(specifications.length, "건") },
    { id: "lots", title: "Inspection Lot", value: lots.length, unit: "건", status: statusFor(lots.length, { warning: 30, danger: 100 }), ...trendFor(lots.length, "건") },
    { id: "openLots", title: "검사 진행 중", value: lots.filter((l) => l.status !== "CLOSED").length, unit: "건", status: statusFor(lots.filter((l) => l.status !== "CLOSED").length, { warning: 10, danger: 30 }), ...trendFor(lots.filter((l) => l.status !== "CLOSED").length, "건") },
    { id: "ncrs", title: "NCR", value: ncrs.length, unit: "건", status: statusFor(ncrs.length, { warning: 1, danger: 5 }), ...trendFor(ncrs.length, "건") },
    { id: "openNcrs", title: "미조치 NCR", value: ncrs.filter((n) => n.status !== "CLOSED").length, unit: "건", status: statusFor(ncrs.filter((n) => n.status !== "CLOSED").length, { warning: 1, danger: 3 }), ...trendFor(ncrs.filter((n) => n.status !== "CLOSED").length, "건") },
    { id: "capas", title: "CAPA", value: capas.length, unit: "건", status: statusFor(capas.length, { warning: 1, danger: 5 }), ...trendFor(capas.length, "건") },
  ];
  const dashboardMenus = [
    { id: "spec", label: "검사기준", caption: "기준 관리", tone: "purple" as const },
    { id: "lot", label: "Inspection Lot", caption: "검사 실행", tone: "blue" as const },
    { id: "ncr", label: "NCR", caption: "부적합 관리", tone: "rose" as const },
    { id: "capa", label: "CAPA", caption: "시정·예방", tone: "amber" as const },
    { id: "trace", label: "품질 이력", caption: "Traceability", tone: "cyan" as const },
    { id: "analysis", label: "품질 분석", caption: "지표 리포트", tone: "indigo" as const },
  ];

  return <PortalShell><div className="mx-auto max-w-7xl space-y-6">
    <DashboardSection title="주요 KPI" hint="QMS API 4070">
      <DashboardKpiGrid items={dashboardKpis} />
    </DashboardSection>
    <DashboardSection title="메뉴">
      <DashboardMenuGrid items={dashboardMenus} />
    </DashboardSection>
    <header className="page-heading"><p className="text-sm font-semibold tracking-[.22em] text-teal-300">AX PLATFORM · QMS</p><div className="mt-3 flex flex-col gap-3 md:flex-row md:items-end md:justify-between"><div><h1 className="text-3xl font-bold">Quality Workbench</h1><p className="mt-2 text-emerald-100/75">검사기준의 직무분리 승인 흐름과 품질 운영 현황을 기존 QMS API로 확인합니다.</p></div><div className="flex gap-2"><button className="button secondary" disabled={busy} onClick={refresh} type="button">업무 현황 새로고침</button><button className="button secondary" disabled={busy} onClick={checkHealth} type="button">API 상태 {health}</button></div></div></header>
    <section className="token-panel"><label className="label" htmlFor="access-token">QMS 역할별 Keycloak Access Token</label><div className="mt-2 flex flex-col gap-3 md:flex-row"><input id="access-token" className="input flex-1" onChange={(event) => saveToken(event.target.value)} placeholder="Bearer 접두어 없이 토큰만 입력" type="password" value={token} /><button className="button secondary" onClick={() => saveToken("")} type="button">세션 토큰 지우기</button></div><p className="mt-2 text-sm text-teal-100/80">토큰은 이 브라우저 탭 세션에만 보관됩니다. Engineer로 생성·제출하고, 다른 Reviewer로 검토한 뒤, Approver 토큰으로 활성화하세요. 화면은 SoD를 우회하지 않습니다.</p></section>
    <p aria-live="polite" className="notice">{notice}</p>
    <section className="grid gap-4 md:grid-cols-4"><Metric label="검사기준" value={specifications.length} /><Metric label="Inspection Lot" value={lots.length} /><Metric label="NCR" value={ncrs.length} /><Metric label="CAPA" value={capas.length} /></section>
    <div className="grid gap-6 xl:grid-cols-[.88fr_1.12fr]"><section className="panel"><h2>검사기준 생성</h2><p className="hint">Engineer 역할로 하나의 필수 검사 특성을 포함한 기준을 만듭니다.</p><form className="mt-5 grid gap-3" onSubmit={createSpecification}><input className="input" onChange={(event) => setCode(event.target.value)} placeholder="검사기준 코드" required value={code} /><div className="grid gap-3 sm:grid-cols-2"><input className="input" onChange={(event) => setRevision(event.target.value)} placeholder="개정" required value={revision} /><select className="input" onChange={(event) => setInspectionType(event.target.value)} value={inspectionType}><option>INCOMING</option><option>IN_PROCESS</option><option>FINAL</option><option>OUTGOING</option><option>CUSTOMER_RETURN</option></select></div><input className="input" onChange={(event) => setCharacteristicCode(event.target.value)} placeholder="검사 특성 코드" required value={characteristicCode} /><input className="input" onChange={(event) => setCharacteristicName(event.target.value)} placeholder="검사 특성명" required value={characteristicName} /><button className="button" disabled={busy} type="submit">Engineer로 검사기준 생성</button></form></section>
      <section className="panel"><h2>검사기준 승인 흐름</h2><p className="hint">승인 전이에는 현재 버전과 해당 역할의 토큰이 필요합니다. 활성화는 검토가 기록된 기준에만 표시합니다.</p><div className="mt-5 table-wrap"><table><thead><tr><th>코드</th><th>유형</th><th>상태</th><th>직무분리 전이</th></tr></thead><tbody>{specifications.map((specification) => <tr key={specification.id}><td><strong>{specification.code}</strong><small>Rev.{specification.revision} · v{specification.version}</small></td><td>{specification.inspectionType}</td><td><Badge value={specification.status} /></td><td>{specification.status === "DRAFT" && <button className="button small" disabled={busy} onClick={() => transition(specification, "submit")} type="button">Engineer 제출</button>}{specification.status === "IN_REVIEW" && !specification.reviewedBy && <button className="button small" disabled={busy} onClick={() => transition(specification, "review")} type="button">Reviewer 검토</button>}{specification.status === "IN_REVIEW" && specification.reviewedBy && <button className="button small" disabled={busy} onClick={() => transition(specification, "activate")} type="button">Approver 활성화</button>}</td></tr>)}{specifications.length === 0 && <Empty colspan={4} text="검사기준이 없습니다." />}</tbody></table></div></section></div>
    <div className="grid gap-6 xl:grid-cols-3"><ReadOnlyPanel badgeColumn={3} title="Inspection Lot 현황" headers={["Lot", "유형", "상태", "판정"]} rows={lots.map((lot) => [lot.lotNo ?? lot.id.slice(0, 8), lot.inspectionType, lot.status, lot.decision ?? "미판정"])} empty="Inspection Lot이 없습니다." /><ReadOnlyPanel badgeColumn={3} title="NCR 현황" headers={["설명", "심각도", "출처", "상태"]} rows={ncrs.map((ncr) => [ncr.description, ncr.severity, ncr.sourceType, ncr.status])} empty="NCR이 없습니다." /><ReadOnlyPanel badgeColumn={1} title="CAPA 현황" headers={["제목", "상태", "기한"]} rows={capas.map((capa) => [capa.title, capa.status, new Date(capa.dueDate).toLocaleDateString("ko-KR")])} empty="CAPA가 없습니다." /></div>
  </div></PortalShell>;
}

function Metric({ label, value }: { label: string; value: number }) { return <div className="metric"><span>{label}</span><strong>{value}</strong></div>; }
function Badge({ value }: { value: string }) { return <span className="badge">{value}</span>; }
function Empty({ colspan, text }: { colspan: number; text: string }) { return <tr><td className="empty" colSpan={colspan}>{text}</td></tr>; }
function ReadOnlyPanel({ title, headers, rows, empty, badgeColumn }: { title: string; headers: string[]; rows: string[][]; empty: string; badgeColumn: number }) { return <section className="panel"><h2>{title}</h2><p className="hint">외부 원본과 실행 상태는 조회만 제공합니다.</p><div className="mt-5 table-wrap"><table><thead><tr>{headers.map((header) => <th key={header}>{header}</th>)}</tr></thead><tbody>{rows.map((row, index) => <tr key={`${row[0]}-${index}`}>{row.map((value, cell) => <td key={headers[cell]}>{cell === badgeColumn ? <Badge value={value} /> : value}</td>)}</tr>)}{rows.length === 0 && <Empty colspan={headers.length} text={empty} />}</tbody></table></div></section>; }
