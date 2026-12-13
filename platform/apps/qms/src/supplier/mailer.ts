// 협력사 메일 전송(DEC-QMS-WEB-049-6). 표준 라이브러리만 쓰는 최소 SMTP 클라이언트(의존성 추가 없음).
// 본문에는 사건 내용을 넣지 않고 포털 링크만 담는다. AUTH는 TLS 위에서만 보낸다. 비밀번호·수신 주소는 오류 문장에 넣지 않는다.
// ponytail: 연결 재사용·첨부·DKIM 없음. 대량 발송이 필요하면 사내 메일 릴레이(SMTP_HOST)로 위임하거나 라이브러리로 교체.
import net from "node:net";
import { once } from "node:events";
import tls from "node:tls";

export type MailConfig = { host: string; port: number; secure: "none" | "tls" | "starttls"; user?: string; password?: string; from: string; portalUrl: string; pollMs: number; backoffMs: number };

const int = (raw: string | undefined, fallback: number, min: number, max: number) => {
  const value = raw === undefined || raw.trim() === "" ? fallback : Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
};
const EMAIL = /^[^\s@<>"',;:\\]+@[^\s@<>"',;:\\]+\.[^\s@<>"',;:\\]+$/;
export const isMailbox = (value: string) => value.length <= 254 && EMAIL.test(value);

// SMTP_HOST·SMTP_FROM이 모두 있어야 켜진다. 아니면 undefined(포털 수신함만 동작).
export function loadMailConfig(env: NodeJS.ProcessEnv = process.env): MailConfig | undefined {
  const host = env.SMTP_HOST?.trim(); const from = env.SMTP_FROM?.trim();
  if (!host || !from || !isMailbox(from)) return undefined;
  // 오타(대소문자 등)로 평문 전송으로 떨어지지 않도록, 값이 있는데 허용 목록 밖이면 메일을 끈다.
  const rawSecure = env.SMTP_SECURE?.trim().toLowerCase() ?? "";
  if (rawSecure && !["none", "tls", "starttls"].includes(rawSecure)) return undefined;
  const secure = rawSecure as MailConfig["secure"];
  const web = (env.QMS_WEB_BASE_URL?.trim() || "http://localhost:3004").replace(/\/+$/, "");
  return {
    host, from, port: int(env.SMTP_PORT, 587, 1, 65_535), secure: secure === "tls" || secure === "starttls" ? secure : "none",
    user: env.SMTP_USER?.trim() || undefined, password: env.SMTP_PASSWORD || undefined,
    portalUrl: (env.PORTAL_BASE_URL?.trim() || `${web}/portal`).replace(/\/+$/, ""),
    pollMs: int(env.PORTAL_MAIL_POLL_MS, 60_000, 100, 3_600_000), backoffMs: int(env.PORTAL_MAIL_BACKOFF_MS, 60_000, 1, 3_600_000),
  };
}

type Sock = net.Socket | tls.TLSSocket;
type Reply = { code: number; text: string };
function reader(socket: Sock) {
  let buf = ""; let waiter: { ok: (r: Reply) => void; fail: (e: Error) => void } | null = null; let broken: Error | null = null; const ready: Reply[] = [];
  const pump = () => {
    for (;;) {
      const m = /^(?:\d{3}-[^\n]*\n)*\d{3} [^\n]*\n/.exec(buf);
      if (!m) return;
      buf = buf.slice(m[0].length);
      const reply = { code: Number(m[0].slice(0, 3)), text: m[0] };
      if (waiter) { const w = waiter; waiter = null; w.ok(reply); } else ready.push(reply);
    }
  };
  socket.on("data", (d: Buffer) => { buf += d.toString("utf8"); pump(); });
  const die = (e: Error) => { broken = e; waiter?.fail(e); waiter = null; };
  socket.on("error", die); socket.on("close", () => die(new Error("SMTP connection closed")));
  return { next: () => (ready.length ? Promise.resolve(ready.shift()!) : broken ? Promise.reject(broken) : new Promise<Reply>((ok, fail) => { waiter = { ok, fail }; })) };
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const header = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const wrap = (s: string) => (s.match(/.{1,76}/g) ?? []).join("\r\n");

export async function sendMail(cfg: MailConfig, to: string, subject: string, text: string): Promise<void> {
  if (!isMailbox(to)) throw new Error("Invalid recipient");
  if (/[\r\n]/.test(subject)) throw new Error("Invalid subject");
  const domain = cfg.from.split("@")[1];
  let socket: Sock = cfg.secure === "tls" ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }) : net.connect({ host: cfg.host, port: cfg.port });
  socket.setTimeout(15_000, () => socket.destroy(new Error("SMTP timeout")));
  const deadline = setTimeout(() => socket.destroy(new Error("SMTP timeout")), 40_000); // 전체 상한(릴레이 선점 시간 120초보다 짧게)
  try {
    await once(socket, cfg.secure === "tls" ? "secureConnect" : "connect");
    let r = reader(socket);
    const expect = async (codes: number[], what: string) => { const rep = await r.next(); if (!codes.includes(rep.code)) throw new Error(`SMTP ${rep.code} at ${what}`); return rep; };
    const cmd = async (line: string, codes: number[], what: string) => { socket.write(`${line}\r\n`); return expect(codes, what); };
    await expect([220], "greeting");
    await cmd(`EHLO ${domain}`, [250], "EHLO");
    if (cfg.secure === "starttls") {
      await cmd("STARTTLS", [220], "STARTTLS");
      socket.removeAllListeners("data");
      socket = tls.connect({ socket, servername: cfg.host });
      socket.setTimeout(15_000, () => socket.destroy(new Error("SMTP timeout")));
      await once(socket, "secureConnect");
      r = reader(socket);
      await cmd(`EHLO ${domain}`, [250], "EHLO");
    }
    if (cfg.user) {
      if (cfg.secure === "none") throw new Error("SMTP AUTH requires TLS");
      await cmd(`AUTH PLAIN ${b64(`\0${cfg.user}\0${cfg.password ?? ""}`)}`, [235], "AUTH");
    }
    await cmd(`MAIL FROM:<${cfg.from}>`, [250], "MAIL");
    await cmd(`RCPT TO:<${to}>`, [250, 251], "RCPT");
    await cmd("DATA", [354], "DATA");
    const message = [
      `From: ${cfg.from}`, `To: ${to}`, `Subject: ${header(subject)}`, `Date: ${new Date().toUTCString()}`, `Message-ID: <${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}@${domain}>`,
      "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", wrap(b64(text)),
    ].join("\r\n");
    // 본문이 base64라 줄 첫머리의 "."이 생기지 않는다(dot-stuffing 불필요).
    await cmd(`${message}\r\n.`, [250], "message");
    socket.end("QUIT\r\n");
  } finally { clearTimeout(deadline); socket.destroy(); }
}
