// CRM Lead와 Opportunity의 승인된 업무 API를 조작하는 개발용 Workbench 화면이다.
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

type Lead = { id: string; prospectName: string; contactName?: string; email?: string; source?: string; status: string; version: number };
type Opportunity = { id: string; name: string; stage: string; status: string; expectedAmount: string; currency: string; probability: number; handoffStatus: string; version: number };
type ServiceRequest = { id: string; title: string; priority: string; status: string; queue: string; responseDueAt: string };
type CustomerClaim = { id: string; title: string; severity: string; status: string; customerCommunicationStatus: string };
type Page<T> = { items: T[]; total: number };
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

function nextStage(stage: string) {
  return ({ OPEN: "DISCOVERY", DISCOVERY: "PROPOSAL", PROPOSAL: "NEGOTIATION", NEGOTIATION: "WON" } as Record<string, string>)[stage];
}

function PortalShell({ children }: { children: ReactNode }) {
  return <main className="mes-shell">
    <header className="mes-header"><div className="mes-brand"><strong>AX-CRM</strong><span>CRM HQ</span></div><div className="mes-tools"><span className="mes-search">⌕ 고객, Lead, Opportunity 검색</span><span className="mes-user">● CRM 관리자</span></div></header>
    <nav className="mes-nav" aria-label="CRM 업무 메뉴"><span title="홈"><svg className="ax-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></span><span>☆ MY</span><div className="mes-nav-divider" /><span className="active">Lead</span><span>Opportunity</span><span>고객 정보</span><span>서비스 요청</span><span>고객 클레임</span><span>영업 분석</span></nav>
    <div className="mes-layout"><aside className="mes-sidebar"><div className="mes-sidebar-head"><strong>Lead</strong><small>3개 그룹 · 5개 메뉴</small></div><section><h2>영업 관리</h2><span>• Lead</span><span>• Opportunity</span></section><section><h2>고객 서비스</h2><span>• Service Request</span><span>• Customer Claim</span></section><section><h2>고객 정보</h2><span>• 고객 현황</span></section></aside><div className="mes-content">{children}</div></div>
  </main>;
}

export function CrmWorkbench() {
  const [token, setToken] = useState("");
  const [health, setHealth] = useState("확인 전");
  const [notice, setNotice] = useState("CRM API 4060 연결을 확인하세요.");
  const [leads, setLeads] = useState<Lead[]>([]);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [requests, setRequests] = useState<ServiceRequest[]>([]);
  const [claims, setClaims] = useState<CustomerClaim[]>([]);
  const [prospectName, setProspectName] = useState("");
  const [contactName, setContactName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => setToken(sessionStorage.getItem("crm-workbench-access-token") ?? ""), []);

  async function request<T>(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (token) headers.set("authorization", `Bearer ${token}`);
    if (init.body) headers.set("content-type", "application/json");
    if (init.method && init.method !== "GET") headers.set("idempotency-key", crypto.randomUUID());
    const response = await fetch(`/api/crm/${path}`, { ...init, headers, cache: "no-store" });
    const body = (await response.json().catch(() => ({}))) as unknown;
    if (!response.ok) throw new Error(problem(body));
    return body as T;
  }

  async function refresh() {
    setBusy(true);
    try {
      const [leadPage, opportunityPage, requestRows, claimRows] = await Promise.all([
        request<Page<Lead>>("leads?size=50"), request<Page<Opportunity>>("opportunities?size=50"), request<ServiceRequest[]>("service-requests"), request<CustomerClaim[]>("customer-claims"),
      ]);
      setLeads(leadPage.items); setOpportunities(opportunityPage.items); setRequests(requestRows); setClaims(claimRows);
      setNotice(`Lead ${leadPage.total}건, Opportunity ${opportunityPage.total}건, Service Request ${requestRows.length}건, Claim ${claimRows.length}건을 조회했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "CRM 데이터를 조회하지 못했습니다.");
    } finally { setBusy(false); }
  }

  async function checkHealth() {
    setBusy(true);
    try {
      const value = await request<Health>("health");
      setHealth(value.status ?? "응답 수신"); setNotice(`${value.service ?? "CRM"} 준비 상태를 확인했습니다.`);
    } catch (error) {
      setHealth("연결 실패"); setNotice(error instanceof Error ? error.message : "CRM API에 연결할 수 없습니다.");
    } finally { setBusy(false); }
  }

  async function createLead(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true);
    try {
      const created = await request<Lead>("leads", { method: "POST", body: JSON.stringify({ prospectName, contactName: contactName || undefined, email: email || undefined, source: "WEB" }) });
      setProspectName(""); setContactName(""); setEmail(""); setNotice(`${created.prospectName} Lead를 생성했습니다.`); await refresh();
    } catch (error) { setNotice(error instanceof Error ? error.message : "Lead를 생성하지 못했습니다."); }
    finally { setBusy(false); }
  }

  async function qualify(lead: Lead, decision: "START" | "QUALIFY") {
    setBusy(true);
    try {
      const updated = await request<Lead>(`leads/${lead.id}/qualify`, { method: "POST", headers: { "if-match-version": String(lead.version) }, body: JSON.stringify({ decision }) });
      setNotice(`${updated.prospectName}을 ${updated.status} 상태로 전환했습니다.`); await refresh();
    } catch (error) { setNotice(error instanceof Error ? error.message : "Lead 상태를 전환하지 못했습니다."); }
    finally { setBusy(false); }
  }

  async function advance(opportunity: Opportunity) {
    const stage = nextStage(opportunity.stage);
    if (!stage) return;
    setBusy(true);
    try {
      const updated = await request<Opportunity>(`opportunities/${opportunity.id}/stage`, { method: "POST", headers: { "if-match-version": String(opportunity.version) }, body: JSON.stringify({ stage }) });
      setNotice(`${updated.name}을 ${updated.stage} 단계로 전환했습니다.`); await refresh();
    } catch (error) { setNotice(error instanceof Error ? error.message : "Opportunity 단계를 전환하지 못했습니다."); }
    finally { setBusy(false); }
  }

  function saveToken(value: string) { setToken(value); sessionStorage.setItem("crm-workbench-access-token", value); }

  // 전사 대시보드 룩앤필 통일 (2026-07-31). SSOT는 app/components/ax-dashboard.tsx.
  const dashboardKpis: DashboardKpi[] = [
    { id: "leads", title: "전체 Lead", value: leads.length, unit: "건", status: statusFor(leads.length, { warning: 50, danger: 200 }), ...trendFor(leads.length, "건") },
    { id: "openLeads", title: "진행 중 Lead", value: leads.filter((l) => l.status !== "CONVERTED" && l.status !== "LOST").length, unit: "건", status: statusFor(leads.filter((l) => l.status !== "CONVERTED" && l.status !== "LOST").length, { warning: 30, danger: 100 }), ...trendFor(leads.filter((l) => l.status !== "CONVERTED" && l.status !== "LOST").length, "건") },
    { id: "opps", title: "Opportunity", value: opportunities.length, unit: "건", status: statusFor(opportunities.length, { warning: 50, danger: 200 }), ...trendFor(opportunities.length, "건") },
    { id: "wonOpps", title: "수주 완료", value: opportunities.filter((o) => o.stage === "WON").length, unit: "건", status: "normal", ...trendFor(opportunities.filter((o) => o.stage === "WON").length, "건") },
    { id: "requests", title: "서비스 요청", value: requests.length, unit: "건", status: statusFor(requests.length, { warning: 10, danger: 30 }), ...trendFor(requests.length, "건") },
    { id: "claims", title: "고객 클레임", value: claims.length, unit: "건", status: statusFor(claims.length, { warning: 1, danger: 5 }), ...trendFor(claims.length, "건") },
  ];
  const dashboardMenus = [
    { id: "lead", label: "Lead", caption: "영업 기회 발굴", tone: "purple" as const },
    { id: "opportunity", label: "Opportunity", caption: "단계 관리", tone: "blue" as const },
    { id: "customer", label: "고객 정보", caption: "고객 현황", tone: "green" as const },
    { id: "service", label: "서비스 요청", caption: "응대 큐", tone: "amber" as const },
    { id: "claim", label: "고객 클레임", caption: "심각도 추적", tone: "rose" as const },
    { id: "analysis", label: "영업 분석", caption: "성과 리포트", tone: "indigo" as const },
  ];

  return <PortalShell><div className="mx-auto max-w-7xl space-y-6">
    <DashboardSection title="주요 KPI" hint="CRM API 4060">
      <DashboardKpiGrid items={dashboardKpis} />
    </DashboardSection>
    <DashboardSection title="메뉴">
      <DashboardMenuGrid items={dashboardMenus} />
    </DashboardSection>
    <header className="page-heading"><p className="text-sm font-semibold tracking-[.22em] text-violet-300">AX PLATFORM · CRM</p><div className="mt-3 flex flex-col gap-3 md:flex-row md:items-end md:justify-between"><div><h1 className="text-3xl font-bold">CRM Workbench</h1><p className="mt-2 text-slate-300">Lead와 Opportunity 업무, 서비스·Claim 현황을 기존 CRM API로 확인합니다.</p></div><div className="flex gap-2"><button className="button secondary" disabled={busy} onClick={refresh} type="button">업무 현황 새로고침</button><button className="button secondary" disabled={busy} onClick={checkHealth} type="button">API 상태 {health}</button></div></div></header>
    <section className="token-panel"><label className="label" htmlFor="access-token">CRM 역할별 Keycloak Access Token</label><div className="mt-2 flex flex-col gap-3 md:flex-row"><input id="access-token" className="input flex-1" onChange={(event) => saveToken(event.target.value)} placeholder="Bearer 접두어 없이 토큰만 입력" type="password" value={token} /><button className="button secondary" onClick={() => saveToken("")} type="button">세션 토큰 지우기</button></div><p className="mt-2 text-sm text-amber-100/80">토큰은 이 브라우저 탭 세션에만 보관됩니다. Lead는 Sales 역할, Opportunity Stage 전환은 Sales Manager 역할이 필요합니다.</p></section>
    <p aria-live="polite" className="notice">{notice}</p>
    <section className="grid gap-4 md:grid-cols-4"><Metric label="Lead" value={leads.length} /><Metric label="Opportunity" value={opportunities.length} /><Metric label="Service Request" value={requests.length} /><Metric label="Customer Claim" value={claims.length} /></section>
    <div className="grid gap-6 xl:grid-cols-[.9fr_1.1fr]"><section className="panel"><h2>Lead 생성과 자격전환</h2><form className="mt-5 grid gap-3" onSubmit={createLead}><input className="input" onChange={(event) => setProspectName(event.target.value)} placeholder="잠재 고객명" required value={prospectName} /><input className="input" onChange={(event) => setContactName(event.target.value)} placeholder="담당자명" value={contactName} /><input className="input" onChange={(event) => setEmail(event.target.value)} placeholder="담당자 이메일" type="email" value={email} /><button className="button" disabled={busy} type="submit">Sales로 Lead 생성</button></form><div className="mt-6 table-wrap"><table><thead><tr><th>잠재 고객</th><th>상태</th><th>전환</th></tr></thead><tbody>{leads.map((lead) => <tr key={lead.id}><td><strong>{lead.prospectName}</strong><small>{lead.contactName ?? lead.email ?? "담당자 미지정"}</small></td><td><Badge value={lead.status} /></td><td>{lead.status === "NEW" && <button className="button small" disabled={busy} onClick={() => qualify(lead, "START")} type="button">자격검토 시작</button>}{lead.status === "QUALIFYING" && <button className="button small" disabled={busy} onClick={() => qualify(lead, "QUALIFY")} type="button">자격확정</button>}</td></tr>)}{leads.length === 0 && <Empty colspan={3} text="Lead가 없습니다." />}</tbody></table></div></section>
      <section className="panel"><h2>Opportunity Pipeline</h2><p className="hint">전진 가능한 Stage만 표시합니다. ERP Handoff와 수주 생성은 이 화면의 범위 밖입니다.</p><div className="mt-5 table-wrap"><table><thead><tr><th>기회</th><th>Stage</th><th>금액</th><th>다음 단계</th></tr></thead><tbody>{opportunities.map((opportunity) => <tr key={opportunity.id}><td><strong>{opportunity.name}</strong><small>{opportunity.handoffStatus}</small></td><td><Badge value={opportunity.stage} /></td><td>{opportunity.expectedAmount} {opportunity.currency}</td><td>{nextStage(opportunity.stage) && <button className="button small" disabled={busy} onClick={() => advance(opportunity)} type="button">{nextStage(opportunity.stage)}로 전환</button>}</td></tr>)}{opportunities.length === 0 && <Empty colspan={4} text="Opportunity가 없습니다." />}</tbody></table></div></section></div>
    <div className="grid gap-6 xl:grid-cols-2"><ReadOnlyPanel title="Service Request 현황" headers={["제목", "우선순위", "상태", "Queue"]} rows={requests.map((request) => [request.title, request.priority, request.status, request.queue])} empty="Service Request가 없습니다." /><ReadOnlyPanel title="Customer Claim 현황" headers={["제목", "심각도", "상태", "고객 안내"]} rows={claims.map((claim) => [claim.title, claim.severity, claim.status, claim.customerCommunicationStatus])} empty="Customer Claim이 없습니다." /></div>
  </div></PortalShell>;
}

function Metric({ label, value }: { label: string; value: number }) { return <div className="metric"><span>{label}</span><strong>{value}</strong></div>; }
function Badge({ value }: { value: string }) { return <span className="badge">{value}</span>; }
function Empty({ colspan, text }: { colspan: number; text: string }) { return <tr><td className="empty" colSpan={colspan}>{text}</td></tr>; }
function ReadOnlyPanel({ title, headers, rows, empty }: { title: string; headers: string[]; rows: string[][]; empty: string }) { return <section className="panel"><h2>{title}</h2><p className="hint">외부 원본과 고객 안내 상태는 조회만 제공합니다.</p><div className="mt-5 table-wrap"><table><thead><tr>{headers.map((header) => <th key={header}>{header}</th>)}</tr></thead><tbody>{rows.map((row, index) => <tr key={`${row[0]}-${index}`}>{row.map((value, cell) => <td key={headers[cell]}>{cell === 2 ? <Badge value={value} /> : value}</td>)}</tr>)}{rows.length === 0 && <Empty colspan={headers.length} text={empty} />}</tbody></table></div></section>; }
