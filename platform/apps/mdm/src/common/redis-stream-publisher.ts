// 외부 의존성 없이 Node net 소켓(RESP2)으로 Redis Streams XADD를 발행한다(ADR-005·025 Phase 3).
import * as net from 'node:net';

export interface RedisEndpoint {
  host: string;
  port: number;
}

export function parseRedisUrl(raw: string | undefined): RedisEndpoint | null {
  if (!raw || !raw.trim()) {
    return null;
  }
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'redis:') {
      return null;
    }
    return {
      host: u.hostname || '127.0.0.1',
      port: u.port ? Number(u.port) : 6379,
    };
  } catch {
    return null;
  }
}

export function encodeRespArray(args: string[]): Buffer {
  const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`, 'utf8')];
  for (const arg of args) {
    const buf = Buffer.from(arg, 'utf8');
    parts.push(Buffer.from(`$${buf.length}\r\n`, 'utf8'), buf, Buffer.from('\r\n', 'utf8'));
  }
  return Buffer.concat(parts);
}

export function encodeXaddCommand(
  streamKey: string,
  eventId: string,
  eventType: string,
  payloadJson: string,
  maxLen = 10000,
): Buffer {
  return encodeRespArray([
    'XADD',
    streamKey,
    'MAXLEN',
    '~',
    String(maxLen),
    '*',
    'event_id',
    eventId,
    'event_type',
    eventType,
    'payload',
    payloadJson,
  ]);
}

export class RedisStreamPublisher {
  private readonly endpoint: RedisEndpoint | null;
  private readonly streamKey: string;
  private readonly timeoutMs: number;

  constructor(
    url = process.env.REDIS_STREAMS_URL,
    streamKey = process.env.MDM_REDIS_STREAM ?? 'ax:events:mdm',
    timeoutMs = 3000,
  ) {
    this.endpoint = parseRedisUrl(url);
    this.streamKey = streamKey;
    this.timeoutMs = timeoutMs;
  }

  get enabled(): boolean {
    return this.endpoint !== null;
  }

  async publish(eventId: string, eventType: string, payload: unknown): Promise<string | null> {
    if (!this.endpoint) {
      return null;
    }
    const { host, port } = this.endpoint;
    const cmd = encodeXaddCommand(this.streamKey, eventId, eventType, JSON.stringify(payload));

    return new Promise<string>((resolve, reject) => {
      const socket = net.createConnection({ host, port });
      let response = '';
      let settled = false;

      const finish = (err?: Error, val?: string) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (err) reject(err);
        else resolve(val ?? '');
      };

      socket.setTimeout(this.timeoutMs, () => finish(new Error(`redis timeout (${this.timeoutMs}ms)`)));
      socket.on('error', (err) => finish(err));
      socket.on('connect', () => socket.write(cmd));
      socket.on('data', (chunk) => {
        response += chunk.toString('utf8');
        if (response.startsWith('-')) {
          finish(new Error(`redis error: ${response.trim()}`));
        } else if (response.includes('\r\n')) {
          const lines = response.split('\r\n');
          if (response.startsWith('$') && lines.length >= 3) {
            finish(undefined, lines[1]);
          } else if (response.startsWith('+')) {
            finish(undefined, lines[0].slice(1));
          }
        }
      });
    });
  }
}
