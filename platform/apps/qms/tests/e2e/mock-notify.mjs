// 개발 전용 Slack·Telegram 수신 Mock(기본 4051). 외부로 나가지 않는다(H-05).
// POST /slack {text}, POST /bot<token>/sendMessage {chat_id,text} 수신 기록, GET /__log 조회, POST|GET /__fail?n= 다음 n회 500, /__reset 초기화.
import http from "node:http";

const PORT = Number(process.env.MOCK_NOTIFY_PORT ?? 4051);
let log = [];
let failNext = 0;

http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const send = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (url.pathname === "/__log") return send(200, log);
    if (url.pathname === "/__reset") { log = []; failNext = 0; return send(200, { ok: true }); }
    if (url.pathname === "/__fail") { failNext = Number(url.searchParams.get("n") ?? 1); return send(200, { failNext }); }
    const channel = url.pathname === "/slack" ? "SLACK" : /^\/bot[^/]+\/sendMessage$/.test(url.pathname) ? "TELEGRAM" : null;
    if (req.method !== "POST" || !channel) return send(404, { ok: false });
    let parsed = {};
    try { parsed = JSON.parse(body); } catch { return send(400, { ok: false }); }
    const failed = failNext > 0;
    if (failed) failNext -= 1;
    // 토큰은 경로에 있으나 기록에는 남기지 않는다(채널·본문·실패 여부만).
    log.push({ channel, text: parsed.text, chatId: parsed.chat_id, failed, at: new Date().toISOString() });
    return failed ? send(500, { ok: false }) : send(200, { ok: true });
  });
}).listen(PORT, "127.0.0.1", () => console.log(`mock-notify listening on ${PORT}`));
