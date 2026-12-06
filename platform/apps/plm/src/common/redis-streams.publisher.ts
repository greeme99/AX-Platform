// ADR-005 Redis Streams 무의존성(zero-dep) XADD 발행기. Outbox CloudEvents를 Redis Stream에 기록한다.
import net from "node:net";

function encodeRespCommand(args: string[]): Buffer {
  const parts: string[] = [`*${args.length}\r\n`];
  for (const arg of args) {
    const byteLength = Buffer.byteLength(arg, "utf8");
    parts.push(`$${byteLength}\r\n${arg}\r\n`);
  }
  return Buffer.from(parts.join(""), "utf8");
}

export async function publishToRedisStream(
  redisUrl: string,
  streamKey: string,
  fields: Record<string, string>,
  timeoutMs = 5000,
): Promise<string> {
  const parsed = new URL(redisUrl);
  const host = parsed.hostname || "127.0.0.1";
  const port = parsed.port ? Number(parsed.port) : 6379;

  const args = ["XADD", streamKey, "MAXLEN", "~", "10000", "*"];
  for (const [k, v] of Object.entries(fields)) {
    args.push(k, v);
  }
  const command = encodeRespCommand(args);

  return new Promise<string>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let buffer = "";
    let settled = false;
    const finish = (err: Error | null, result?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve(result ?? "");
    };

    socket.setTimeout(timeoutMs, () => finish(new Error(`Redis XADD timeout (${host}:${port})`)));
    socket.on("error", (err) => finish(err));
    socket.on("connect", () => {
      if (parsed.password) {
        socket.write(encodeRespCommand(["AUTH", decodeURIComponent(parsed.password)]));
      }
      socket.write(command);
    });
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\r\n");
      for (let i = 0; i < lines.length - 1; i++) {
        const line = lines[i];
        if (line.startsWith("-")) {
          finish(new Error(`Redis error: ${line.slice(1)}`));
          return;
        }
        if (line.startsWith("$") && i + 1 < lines.length - 1) {
          finish(null, lines[i + 1]);
          return;
        }
      }
    });
  });
}
