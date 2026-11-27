// WMS 입고·재고·출고 API를 업무 흐름으로 조작하는 개발용 Workbench 화면이다.
"use client";

import { FormEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import {
  DashboardKpiGrid,
  DashboardMenuGrid,
  DashboardSection,
  statusFor,
  trendFor,
  type DashboardKpi,
} from "./ax-dashboard";

type Warehouse = { id: string; code: string; name: string; companyCode: string; status: string };
type Location = { id: string; code: string; type: string; status: string; warehouse: Warehouse };
type Stock = { warehouseCode: string; locationCode: string; itemId: string; lotNo?: string; uom: string; onHand: string; allocated: string; hold: string; available: string };
type OutboundLine = { lineId: string; itemId: string; instructedQty: string; allocatedQty: string; pickedQty: string; issuedQty: string; uom: string; lotPolicy: string };
type OutboundOrder = { id: string; shipmentInstructionNo: string; warehouseCode: string; requestedShipAt: string; status: string; lines: OutboundLine[] };
type GoodsReceipt = { id: string; receiptNo: string; status: string };
type Health = { status?: string; service?: string };
type ApiError = { detail?: string; message?: string | string[]; error?: string };

function errorMessage(value: unknown) {
  if (typeof value === "object" && value !== null) {
    const error = value as ApiError;
    if (error.detail) return error.detail;
    if (Array.isArray(error.message)) return error.message.join(", ");
    if (error.message) return error.message;
    if (error.error) return error.error;
  }
  return "요청을 처리하지 못했습니다.";
}

function key() {
  return crypto.randomUUID();
}

function remaining(total: string, done: string) {
  return Math.max(0, Number(total) - Number(done)).toString();
}

function PortalShell({ children }: { children: ReactNode }) {
  return <main className="mes-shell">
    <header className="mes-header"><div className="mes-brand"><strong>AX-WMS</strong><span>WMS HQ</span></div><div className="mes-tools"><span className="mes-search">⌕ 창고, 재고, 출하지시 검색</span><span className="mes-user">● WMS 관리자</span></div></header>
    <nav className="mes-nav" aria-label="WMS 업무 메뉴"><span title="홈"><svg className="ax-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></span><span>☆ MY</span><div className="mes-nav-divider" /><span>입고</span><span className="active">재고</span><span>출고</span><span>Picking</span><span>재고 실사</span><span>물류 분석</span></nav>
    <div className="mes-layout"><aside className="mes-sidebar"><div className="mes-sidebar-head"><strong>재고</strong><small>3개 그룹 · 7개 메뉴</small></div><section><h2>재고 관리</h2><span>• 재고 현황</span><span>• Warehouse</span><span>• Location</span></section><section><h2>입고</h2><span>• 입고 확인</span></section><section><h2>출고</h2><span>• 출고 지시</span><span>• Picking</span><span>• Goods Issue</span></section></aside><div className="mes-content">{children}</div></div>
  </main>;
}

export function WmsWorkbench() {
  const [token, setToken] = useState("");
  const [health, setHealth] = useState("확인 전");
  const [notice, setNotice] = useState("WMS API 4030 연결을 확인하세요.");
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [stocks, setStocks] = useState<Stock[]>([]);
  const [orders, setOrders] = useState<OutboundOrder[]>([]);
  const [selectedStockKey, setSelectedStockKey] = useState("");
  const [receiptQty, setReceiptQty] = useState("1");
  const [referenceNo, setReferenceNo] = useState("WEB-MANUAL");
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [pickLocations, setPickLocations] = useState<Record<string, string>>({});
  const [pickQuantities, setPickQuantities] = useState<Record<string, string>>({});
  const [issueQuantities, setIssueQuantities] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => setToken(sessionStorage.getItem("wms-workbench-access-token") ?? ""), []);

  const selectedStock = useMemo(() => stocks.find((stock) => stockKey(stock) === selectedStockKey) ?? null, [selectedStockKey, stocks]);
  const selectedOrder = useMemo(() => orders.find((order) => order.id === selectedOrderId) ?? null, [orders, selectedOrderId]);

  async function request<T>(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (token) headers.set("authorization", `Bearer ${token}`);
    if (init.body) headers.set("content-type", "application/json");
    if (init.method && init.method !== "GET") headers.set("idempotency-key", key());
    const response = await fetch(`/api/wms/${path}`, { ...init, headers, cache: "no-store" });
    const body = (await response.json().catch(() => ({}))) as unknown;
    if (!response.ok) throw new Error(errorMessage(body));
    return body as T;
  }

  async function refresh() {
    setBusy(true);
    try {
      const [warehouseRows, locationRows, stockRows, orderRows] = await Promise.all([
        request<Warehouse[]>("warehouses"), request<Location[]>("locations"), request<Stock[]>("stock"), request<OutboundOrder[]>("outbound-orders"),
      ]);
      setWarehouses(warehouseRows);
      setLocations(locationRows);
      setStocks(stockRows);
      setOrders(orderRows);
      setSelectedStockKey((current) => current || (stockRows[0] ? stockKey(stockRows[0]) : ""));
      setSelectedOrderId((current) => current || orderRows[0]?.id || "");
      setNotice(`창고 ${warehouseRows.length}곳, 재고 ${stockRows.length}건, 출고지시 ${orderRows.length}건을 조회했습니다.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "WMS 데이터를 조회하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function checkHealth() {
    setBusy(true);
    try {
      const value = await request<Health>("health");
      setHealth(value.status ?? "응답 수신");
      setNotice(`${value.service ?? "WMS"} 준비 상태를 확인했습니다.`);
    } catch (error) {
      setHealth("연결 실패");
      setNotice(error instanceof Error ? error.message : "WMS API에 연결할 수 없습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function createReceipt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedStock) return;
    setBusy(true);
    try {
      const receipt = await request<GoodsReceipt>("goods-receipts", {
        method: "POST",
        body: JSON.stringify({
          warehouseCode: selectedStock.warehouseCode,
          referenceType: "MANUAL",
          referenceNo: `${referenceNo}-${Date.now()}`,
          lines: [{ lineId: key(), itemId: selectedStock.itemId, locationCode: selectedStock.locationCode, quantity: receiptQty, uom: selectedStock.uom, lotNo: selectedStock.lotNo }],
        }),
      });
      const confirmed = await request<GoodsReceipt>(`goods-receipts/${receipt.id}/confirm`, { method: "POST", body: "{}" });
      setNotice(`${confirmed.receiptNo} 입고를 확정했습니다.`);
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "입고를 확정하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function allocate() {
    if (!selectedOrder) return;
    setBusy(true);
    try {
      const updated = await request<OutboundOrder>(`outbound-orders/${selectedOrder.id}/allocate`, { method: "POST", body: JSON.stringify({ allowPartial: true }) });
      setNotice(`${updated.shipmentInstructionNo}을 ${updated.status} 상태로 할당했습니다.`);
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "재고를 할당하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  function stockOptions(itemId: string) {
    return stocks.filter((stock) => stock.itemId === itemId);
  }

  async function pick(line: OutboundLine) {
    if (!selectedOrder) return;
    const candidates = stockOptions(line.itemId);
    const selected = candidates.find((stock) => stockKey(stock) === pickLocations[line.lineId]) ?? candidates[0];
    const locationCode = selected?.locationCode;
    const quantity = pickQuantities[line.lineId] ?? remaining(line.allocatedQty, line.pickedQty);
    if (!locationCode || !quantity || Number(quantity) <= 0) {
      setNotice("Picking 위치와 수량을 입력하세요.");
      return;
    }
    setBusy(true);
    try {
      const updated = await request<OutboundOrder>(`outbound-orders/${selectedOrder.id}/picks`, {
        method: "POST",
        body: JSON.stringify({ lines: [{ outboundLineId: line.lineId, locationCode, lotNo: selected?.lotNo, quantity }] }),
      });
      setNotice(`${updated.shipmentInstructionNo} Picking을 처리했습니다.`);
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Picking을 처리하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  async function issue(line: OutboundLine) {
    if (!selectedOrder) return;
    const quantity = issueQuantities[line.lineId] ?? remaining(line.pickedQty, line.issuedQty);
    if (!quantity || Number(quantity) <= 0) {
      setNotice("출고 수량을 입력하세요.");
      return;
    }
    setBusy(true);
    try {
      const updated = await request<OutboundOrder>(`outbound-orders/${selectedOrder.id}/goods-issues`, {
        method: "POST",
        body: JSON.stringify({ lines: [{ outboundLineId: line.lineId, quantity }] }),
      });
      setNotice(`${updated.shipmentInstructionNo} Goods Issue를 처리했습니다.`);
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Goods Issue를 처리하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  function saveToken(value: string) {
    setToken(value);
    sessionStorage.setItem("wms-workbench-access-token", value);
  }

  // 전사 대시보드 룩앤필 통일 (2026-07-31). SSOT는 app/components/ax-dashboard.tsx.
  const dashboardKpis: DashboardKpi[] = [
    { id: "warehouses", title: "창고", value: warehouses.length, unit: "개", status: "normal", ...trendFor(warehouses.length, "개") },
    { id: "locations", title: "로케이션", value: locations.length, unit: "개", status: "normal", ...trendFor(locations.length, "개") },
    { id: "stocks", title: "재고 라인", value: stocks.length, unit: "건", status: "normal", ...trendFor(stocks.length, "건") },
    { id: "orders", title: "출고 지시", value: orders.length, unit: "건", status: statusFor(orders.length, { warning: 20, danger: 60 }), ...trendFor(orders.length, "건") },
    { id: "openOrders", title: "진행 중 출고", value: orders.filter((o) => o.status !== "COMPLETED" && o.status !== "CANCELLED").length, unit: "건", status: statusFor(orders.filter((o) => o.status !== "COMPLETED" && o.status !== "CANCELLED").length, { warning: 10, danger: 30 }), ...trendFor(orders.filter((o) => o.status !== "COMPLETED" && o.status !== "CANCELLED").length, "건") },
    { id: "holdStock", title: "보류 재고", value: stocks.filter((s) => Number(s.hold) > 0).length, unit: "건", status: statusFor(stocks.filter((s) => Number(s.hold) > 0).length, { warning: 1, danger: 5 }), ...trendFor(stocks.filter((s) => Number(s.hold) > 0).length, "건") },
  ];
  const dashboardMenus = [
    { id: "stock", label: "재고 현황", caption: "실물 재고", tone: "purple" as const },
    { id: "warehouse", label: "Warehouse", caption: "창고 마스터", tone: "blue" as const },
    { id: "location", label: "Location", caption: "로케이션", tone: "green" as const },
    { id: "inbound", label: "입고 확인", caption: "입고 처리", tone: "amber" as const },
    { id: "outbound", label: "출고 지시", caption: "지시 관리", tone: "cyan" as const },
    { id: "picking", label: "Picking", caption: "피킹·출고", tone: "rose" as const },
  ];

  return (
    <PortalShell>
      <div className="mx-auto max-w-7xl space-y-6">
        <DashboardSection title="주요 KPI" hint="WMS API 4030">
          <DashboardKpiGrid items={dashboardKpis} />
        </DashboardSection>
        <DashboardSection title="메뉴">
          <DashboardMenuGrid items={dashboardMenus} />
        </DashboardSection>
        <header className="page-heading">
          <p className="text-sm font-semibold tracking-[0.22em] text-emerald-300">AX PLATFORM · WMS</p>
          <div className="mt-3 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
            <div><h1 className="text-3xl font-bold">WMS Workbench</h1><p className="mt-2 text-slate-300">실물재고, 입고 확정, ERP 출하지시 실행을 기존 WMS API로 처리합니다.</p></div>
            <div className="flex gap-2"><button className="button secondary" disabled={busy} onClick={refresh} type="button">업무 현황 새로고침</button><button className="button secondary" disabled={busy} onClick={checkHealth} type="button">API 상태 {health}</button></div>
          </div>
        </header>

        <section className="token-panel">
          <label className="label" htmlFor="access-token">WMS 역할별 Keycloak Access Token</label>
          <div className="mt-2 flex flex-col gap-3 md:flex-row"><input id="access-token" className="input flex-1" onChange={(event) => saveToken(event.target.value)} placeholder="Bearer 접두어 없이 토큰만 입력" type="password" value={token} /><button className="button secondary" onClick={() => saveToken("")} type="button">세션 토큰 지우기</button></div>
          <p className="mt-2 text-sm text-amber-100/80">토큰은 이 브라우저 탭 세션에만 보관됩니다. 조회는 Viewer 이상, 입고·출고 실행은 Operator 이상 역할이 필요합니다.</p>
        </section>

        <p aria-live="polite" className="notice">{notice}</p>

        <section className="grid gap-4 md:grid-cols-3">
          <Metric label="Warehouse" value={warehouses.length} />
          <Metric label="Location" value={locations.length} />
          <Metric label="가용 재고" value={stocks.reduce((sum, stock) => sum + Number(stock.available), 0).toLocaleString()} />
        </section>

        <div className="grid gap-6 xl:grid-cols-[1.05fr_0.95fr]">
          <section className="panel">
            <h2>재고와 입고 확정</h2>
            <p className="hint">MDM Projection으로 이미 활성화된 품목·로케이션 차원만 선택할 수 있습니다.</p>
            <form className="mt-5 grid gap-3 sm:grid-cols-2" onSubmit={createReceipt}>
              <select className="input sm:col-span-2" onChange={(event) => setSelectedStockKey(event.target.value)} required value={selectedStockKey}>
                <option value="">입고 대상 재고 차원을 선택하세요.</option>
                {stocks.map((stock) => <option key={stockKey(stock)} value={stockKey(stock)}>{stock.itemId.slice(0, 8)} · {stock.warehouseCode}/{stock.locationCode} · {stock.onHand} {stock.uom}</option>)}
              </select>
              <input className="input" min="0.001" onChange={(event) => setReceiptQty(event.target.value)} placeholder="입고 수량" required step="0.001" type="number" value={receiptQty} />
              <input className="input" onChange={(event) => setReferenceNo(event.target.value)} placeholder="참조 번호" required value={referenceNo} />
              <button className="button sm:col-span-2" disabled={!selectedStock || busy} type="submit">Operator로 입고 생성·확정</button>
            </form>
            <div className="mt-6 table-wrap"><table><thead><tr><th>창고</th><th>위치</th><th>품목</th><th>현재고</th><th>할당</th><th>가용</th></tr></thead><tbody>{stocks.map((stock) => <tr key={stockKey(stock)}><td>{stock.warehouseCode}</td><td>{stock.locationCode}</td><td>{stock.itemId.slice(0, 12)}</td><td>{stock.onHand} {stock.uom}</td><td>{stock.allocated}</td><td><strong>{stock.available}</strong></td></tr>)}{stocks.length === 0 && <Empty colspan={6} text="재고가 없습니다. 기존 WMS 업무 데이터가 필요합니다." />}</tbody></table></div>
          </section>

          <section className="panel">
            <h2>Warehouse와 Location</h2>
            <p className="hint">WMS가 소유하는 물류 기준정보를 조회합니다.</p>
            <div className="mt-5 table-wrap"><table><thead><tr><th>창고</th><th>명칭</th><th>상태</th></tr></thead><tbody>{warehouses.map((warehouse) => <tr key={warehouse.id}><td>{warehouse.code}</td><td>{warehouse.name}</td><td><Status value={warehouse.status} /></td></tr>)}{warehouses.length === 0 && <Empty colspan={3} text="Warehouse가 없습니다." />}</tbody></table></div>
            <div className="mt-5 table-wrap"><table><thead><tr><th>창고</th><th>Location</th><th>유형</th><th>상태</th></tr></thead><tbody>{locations.map((location) => <tr key={location.id}><td>{location.warehouse.code}</td><td>{location.code}</td><td>{location.type}</td><td><Status value={location.status} /></td></tr>)}{locations.length === 0 && <Empty colspan={4} text="Location이 없습니다." />}</tbody></table></div>
          </section>
        </div>

        <section className="panel">
          <div className="flex flex-col justify-between gap-3 md:flex-row md:items-center"><div><h2>ERP 출하지시 실행</h2><p className="hint">ERP가 발행해 WMS Consumer가 만든 OutboundOrder만 실행합니다.</p></div><select className="input md:w-96" onChange={(event) => setSelectedOrderId(event.target.value)} value={selectedOrderId}><option value="">출하지시를 선택하세요.</option>{orders.map((order) => <option key={order.id} value={order.id}>{order.shipmentInstructionNo} · {order.status}</option>)}</select></div>
          {selectedOrder ? <div className="mt-5 space-y-4"><div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700 bg-slate-950/60 p-4"><p><strong>{selectedOrder.shipmentInstructionNo}</strong> · {selectedOrder.warehouseCode} · <Status value={selectedOrder.status} /></p><button className="button" disabled={selectedOrder.status !== "RECEIVED" || busy} onClick={allocate} type="button">Operator로 재고 할당</button></div><div className="table-wrap"><table><thead><tr><th>품목</th><th>지시</th><th>할당</th><th>Picking</th><th>출고</th><th>Picking 위치·수량</th><th>실행</th></tr></thead><tbody>{selectedOrder.lines.map((line) => <tr key={line.lineId}><td>{line.itemId.slice(0, 12)}</td><td>{line.instructedQty} {line.uom}</td><td>{line.allocatedQty}</td><td>{line.pickedQty}</td><td>{line.issuedQty}</td><td><div className="inline-fields"><select className="compact" onChange={(event) => setPickLocations({ ...pickLocations, [line.lineId]: event.target.value })} value={pickLocations[line.lineId] ?? (stockOptions(line.itemId)[0] ? stockKey(stockOptions(line.itemId)[0]) : "")}><option value="">위치</option>{stockOptions(line.itemId).map((stock) => <option key={stockKey(stock)} value={stockKey(stock)}>{stock.locationCode}{stock.lotNo ? ` · Lot ${stock.lotNo}` : ""}</option>)}</select><input className="compact qty" min="0.001" onChange={(event) => setPickQuantities({ ...pickQuantities, [line.lineId]: event.target.value })} step="0.001" type="number" value={pickQuantities[line.lineId] ?? remaining(line.allocatedQty, line.pickedQty)} /></div></td><td><div className="inline-fields"><button className="button secondary small" disabled={!['ALLOCATED', 'PARTIALLY_ALLOCATED', 'PICKING'].includes(selectedOrder.status) || Number(remaining(line.allocatedQty, line.pickedQty)) <= 0 || busy} onClick={() => pick(line)} type="button">Picking</button><input className="compact qty" min="0.001" onChange={(event) => setIssueQuantities({ ...issueQuantities, [line.lineId]: event.target.value })} step="0.001" type="number" value={issueQuantities[line.lineId] ?? remaining(line.pickedQty, line.issuedQty)} /><button className="button small" disabled={!['READY', 'PARTIALLY_ISSUED'].includes(selectedOrder.status) || Number(remaining(line.pickedQty, line.issuedQty)) <= 0 || busy} onClick={() => issue(line)} type="button">Goods Issue</button></div></td></tr>)}</tbody></table></div></div> : <p className="empty mt-5">ERP가 전달한 OutboundOrder가 없습니다.</p>}
        </section>
      </div>
    </PortalShell>
  );
}

function stockKey(stock: Stock) {
  return [stock.warehouseCode, stock.locationCode, stock.itemId, stock.lotNo ?? "", stock.uom].join("|");
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return <div className="metric"><span>{label}</span><strong>{value}</strong></div>;
}

function Status({ value }: { value: string }) {
  return <span className="badge">{value}</span>;
}

function Empty({ colspan, text }: { colspan: number; text: string }) {
  return <tr><td className="empty" colSpan={colspan}>{text}</td></tr>;
}
