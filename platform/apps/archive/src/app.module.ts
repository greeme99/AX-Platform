// Event Archive 루트 모듈 — 전역 인증 Guard + 수집/조회 모듈 (ADR-024, 문서 26).
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { AxJwtGuard } from './auth/ax-jwt.guard';
import { HealthController } from './health.controller';
import { EventsModule } from './events/events.module';

@Module({
  imports: [PrismaModule, EventsModule],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: AxJwtGuard }],
})
export class AppModule {}
