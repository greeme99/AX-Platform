// QMS 전용 Prisma Client의 생명주기와 전역 주입을 관리한다.
import { Global, Injectable, Module, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "../../node_modules/.prisma-qms/client";

// O1(DEC-QMS-WEB-040): DATABASE_URL에 풀 설정이 없으면 기본값을 붙인다(Prisma 기본 pool_timeout 10초는 느린 DB에서 P2024).
export const POOL_DEFAULTS = { connection_limit: "10", pool_timeout: "30" };
export function withPoolDefaults(raw: string | undefined): string | undefined {
  if (!raw) return raw;
  let url: URL;
  try { url = new URL(raw); } catch { return raw; } // 형식 오류는 Prisma가 보고하게 둔다.
  for (const [k, v] of Object.entries(POOL_DEFAULTS)) if (!url.searchParams.has(k)) url.searchParams.set(k, v);
  return url.toString();
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() { const url = withPoolDefaults(process.env.DATABASE_URL); super(url ? { datasourceUrl: url } : undefined); }
  async onModuleInit() { await this.$connect(); }
  async onModuleDestroy() { await this.$disconnect(); }
}

@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class PrismaModule {}
