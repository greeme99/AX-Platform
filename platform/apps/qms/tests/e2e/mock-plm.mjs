// 개발 전용 Mock PLM(4041). AX-PLM 실제 계약 모양(/api/v1/parts·revisions·search, site_id, Revision state)과 client_credentials 토큰만 흉내 내며 /__down으로 장애를 켜고 끈다(DEC-QMS-WEB-032, DEC-QP-001).
import http from "node:http";

const PORT = Number(process.env.MOCK_PLM_PORT ?? 4041);
const CLIENT_ID = process.env.PLM_CLIENT_ID ?? "svc-qms-plm";
const CLIENT_SECRET = process.env.PLM_CLIENT_SECRET ?? "mock-plm-secret";
const TOKEN = "mock-plm-service-token";
const id = (n) => `0190f5f8-7c20-7000-8000-00000000${n}`;
// QMS는 PLM_SITE_IDS="1000=SITE-1000-A" 로 띄운다(tests/e2e/README.md).
const part = (n, part_number, name, site_id) => ({ id: id(n), part_number, name, classification: "PCBA", site_id, project_id: null, version: 1 });
export const PARTS = {
  active: part("a001", "PCB-A100", "제어 보드 A100", "SITE-1000-A"),
  obsolete: part("a002", "PCB-OLD", "단종 보드", "SITE-1000-A"),
  otherSite: part("a003", "PCB-X", "타 사업장 보드", "SITE-2000"),
  noRevision: part("a004", "PCB-NEW", "신규 보드", "SITE-1000-A"),
  noSite: part("a005", "PCB-NOSITE", "사업장 없는 보드", null),
};
const rev = (n, partId, revision, state) => ({ id: id(n), part_master_id: partId, revision, state, description: null, attributes: {}, version: 1 });
// 부품별 리비전은 PLM처럼 최신순(created_at desc).
const REVISIONS_BY_PART = {
  [PARTS.active.id]: [rev("b001", PARTS.active.id, "C", "Released"), rev("b003", PARTS.active.id, "B", "Obsolete"), rev("b000", PARTS.active.id, "A", "Superseded")],
  [PARTS.obsolete.id]: [rev("b002", PARTS.obsolete.id, "A", "Obsolete")],
  [PARTS.otherSite.id]: [rev("b004", PARTS.otherSite.id, "A", "Released")],
};
const REVISIONS = Object.fromEntries(Object.values(REVISIONS_BY_PART).flat().map((r) => [r.id, r]));
const parts = Object.values(PARTS);
// AX-PLM domains/core/contracts/openapi.yaml EngineeringChange(camelCase, 목록은 배열) 모양. 4M 변경 연결용(DEC-QMS-WEB-044).
const change = (n, changeNo, type, status, title) => ({ id: id(n), changeNo, type, status, title, reason: "mock", priority: "NORMAL", requestedBy: "plm-user", impacts: [], actions: [], version: 1 });
export const CHANGES = [change("c001", "ECO-2026-001", "ECO", "APPROVED", "A100 커넥터 변경"), change("c002", "ECR-2026-009", "ECR", "REJECTED", "반려된 요청")];
let down = false;

http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const send = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    const notFound = () => send(404, { code: "NOT_FOUND", message: "Not found" });
    if (url.pathname === "/__down") { down = url.searchParams.get("on") === "1"; return send(200, { down }); }
    if (url.pathname === "/token" && req.method === "POST") {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") !== "client_credentials" || form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET) return send(401, { error: "invalid_client" });
      return send(200, { access_token: TOKEN, expires_in: 300, token_type: "Bearer" });
    }
    if (down) return send(503, { code: "UNAVAILABLE", message: "PLM down" });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { code: "UNAUTHORIZED", message: "Unauthorized" });
    let m = url.pathname.match(/^\/api\/v1\/parts\/([0-9a-f-]{36})\/revisions$/);
    if (m) return parts.some((p) => p.id === m[1]) ? send(200, REVISIONS_BY_PART[m[1]] ?? []) : notFound();
    m = url.pathname.match(/^\/api\/v1\/parts\/([0-9a-f-]{36})$/);
    if (m) { const row = parts.find((p) => p.id === m[1]); return row ? send(200, row) : notFound(); }
    m = url.pathname.match(/^\/api\/v1\/revisions\/([0-9a-f-]{36})$/);
    if (m) return REVISIONS[m[1]] ? send(200, REVISIONS[m[1]]) : notFound();
    if (url.pathname === "/api/v1/engineering-changes") {
      const status = url.searchParams.get("status");
      return send(200, CHANGES.filter((c) => !status || c.status === status));
    }
    m = url.pathname.match(/^\/api\/v1\/engineering-changes\/([0-9a-f-]{36})$/);
    if (m) { const row = CHANGES.find((c) => c.id === m[1]); return row ? send(200, row) : notFound(); }
    if (url.pathname === "/api/v1/search") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      if (q.length < 2 || q.length > 200) return send(422, { code: "VALIDATION_ERROR", message: "q must be 2-200 characters" });
      // 실 PLM은 토큰 site_ids로 거른다. Mock은 전부 주고 QMS가 회사 사업장으로 다시 거르는지 확인한다.
      const items = parts.filter((p) => p.part_number.toLowerCase().includes(q) || p.name.toLowerCase().includes(q))
        .map((p) => ({ object_type: "PartMaster", id: p.id, number: p.part_number, title: p.name, classification: p.classification, site_id: p.site_id, project_id: p.project_id }));
      return send(200, { items, mode: "database" });
    }
    notFound();
  });
}).listen(PORT, "127.0.0.1", () => console.log(`mock plm on ${PORT}`));
