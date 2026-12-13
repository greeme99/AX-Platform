// 개발 전용 SMTP 수신 Mock(SMTP 4025, 조회 HTTP 4026). 외부로 나가지 않는다.
// 받은 메일은 메모리에만 기록한다. GET :4026/__log, POST|GET /__fail?n= 다음 n회 DATA를 452로 거절, /__reset 초기화.
import http from "node:http";
import net from "node:net";

const SMTP = Number(process.env.MOCK_SMTP_PORT ?? 4025), API = Number(process.env.MOCK_SMTP_HTTP_PORT ?? 4026);
let log = [];
let failNext = 0;

net.createServer((socket) => {
  let buf = ""; let data = null; let mail = { from: "", to: [] };
  const say = (line) => socket.write(`${line}\r\n`);
  say("220 mock-smtp ready");
  socket.on("error", () => {});
  socket.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    for (;;) {
      if (data !== null) {
        const end = buf.indexOf("\r\n.\r\n");
        if (end < 0) { data += buf; buf = ""; return; }
        const raw = data + buf.slice(0, end); buf = buf.slice(end + 5); data = null;
        if (failNext > 0) { failNext -= 1; say("452 mock failure"); continue; }
        const headers = raw.split("\r\n\r\n")[0];
        const body = Buffer.from(raw.split("\r\n\r\n").slice(1).join("").replace(/\s+/g, ""), "base64").toString("utf8");
        const subjectRaw = /^Subject: (.*)$/m.exec(headers)?.[1] ?? "";
        const subject = subjectRaw.startsWith("=?UTF-8?B?") ? Buffer.from(subjectRaw.slice(10, -2), "base64").toString("utf8") : subjectRaw;
        log.push({ from: mail.from, to: mail.to, subject, body, at: new Date().toISOString() });
        say("250 queued"); continue;
      }
      const nl = buf.indexOf("\r\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl); buf = buf.slice(nl + 2);
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === "EHLO" || cmd === "HELO") say("250 mock-smtp");
      else if (cmd === "MAIL") { mail = { from: /<(.*)>/.exec(line)?.[1] ?? "", to: [] }; say("250 ok"); }
      else if (cmd === "RCPT") { mail.to.push(/<(.*)>/.exec(line)?.[1] ?? ""); say("250 ok"); }
      else if (cmd === "DATA") { data = ""; say("354 end with <CRLF>.<CRLF>"); }
      else if (cmd === "QUIT") { say("221 bye"); socket.end(); return; }
      else say("502 not supported");
    }
  });
}).listen(SMTP, "127.0.0.1", () => console.log(`mock-smtp listening on ${SMTP}`));

http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${API}`);
  const send = (obj) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (url.pathname === "/__log") return send(log);
  if (url.pathname === "/__reset") { log = []; failNext = 0; return send({ ok: true }); }
  if (url.pathname === "/__fail") { failNext = Number(url.searchParams.get("n") ?? 1); return send({ failNext }); }
  res.writeHead(404); res.end();
}).listen(API, "127.0.0.1");
