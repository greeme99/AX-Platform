// Prisma 전역 모듈 — 모든 도메인 모듈이 PrismaService를 주입받는다.
import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
