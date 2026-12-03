// 개발 전용 Mock PLM 제품 마스터(4041). client_credentials 토큰과 GET products·revisions만 흉내 내며 /__down으로 장애를 켜고 끈다(DEC-QMS-WEB-032).
import http from "node:http";

const PORT = Number(process.env.MOCK_PLM_PORT ?? 4041);
const CLIENT_ID = process.env.PLM_CLIENT_ID ?? "svc-qms-plm";
const CLIENT_SECRET = process.env.PLM_CLIENT_SECRET ?? "mock-plm-secret";
const TOKEN = "mock-plm-service-token";
export const FIXTURES = {
  active: { id: "0190f5f8-7c20-7000-8000-00000000a001", companyCode: "1000", productCode: "PCB-A100", productName: "제어 보드 A100", status: "ACTIVE", currentRevisionId: "0190f5f8-7c20-7000-8000-00000000b001" },
  obsolete: { id: "0190f5f8-7c20-7000-8000-00000000a002", companyCode: "1000", productCode: "PCB-OLD", productName: "단종 보드", status: "OBSOLETE", currentRevisionId: null },
  otherCompany: { id: "0190f5f8-7c20-7000-8000-00000000a003", companyCode: "2000", productCode: "PCB-X", productName: "타사 보드", status: "ACTIVE", currentRevisionId: null },
};
const REVISIONS = { "0190f5f8-7c20-7000-8000-00000000b001": { id: "0190f5f8-7c20-7000-8000-00000000b001", productId: FIXTURES.active.id, revisionCode: "B", status: "RELEASED" } };
const products = Object.values(FIXTURES);
let down = false;

http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const send = (status, value) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (url.pathname === "/__down") { down = url.searchParams.get("on") === "1"; return send(200, { down }); }
    if (url.pathname === "/token" && req.method === "POST") {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") !== "client_credentials" || form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET) return send(401, { error: "invalid_client" });
      return send(200, { access_token: TOKEN, expires_in: 300, token_type: "Bearer" });
    }
    if (down) return send(503, { title: "PLM down" });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { title: "Unauthorized" });
    const product = url.pathname.match(/^\/api\/v1\/products\/([0-9a-f-]{36})$/);
    if (product) { const row = products.find((p) => p.id === product[1]); return row ? send(200, row) : send(404, { title: "Not found" }); }
    const revision = url.pathname.match(/^\/api\/v1\/revisions\/([0-9a-f-]{36})$/);
    if (revision) { const row = REVISIONS[revision[1]]; return row ? send(200, row) : send(404, { title: "Not found" }); }
    if (url.pathname === "/api/v1/products") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      // 실 PLM은 토큰의 company_code로 거른다. Mock은 전부 주고 QMS가 회사로 다시 거르는지 확인한다.
      const items = products.filter((p) => p.productCode.toLowerCase().includes(q) || p.productName.toLowerCase().includes(q));
      return send(200, { items, page: 1, size: 20, total: items.length });
    }
    send(404, { title: "Not found" });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`mock plm on ${PORT}`));
