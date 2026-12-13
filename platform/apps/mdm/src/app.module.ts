// MDM 서비스 루트 모듈 — 전역 인증 Guard·Idempotency 인터셉터 + 도메인 모듈 구성.
import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { CommonModule } from './common/common.module';
import { IdempotencyInterceptor } from './common/idempotency.interceptor';
import { AxJwtGuard } from './auth/ax-jwt.guard';
import { HealthController } from './health.controller';
import { ItemsModule } from './items/items.module';
import { PartnersModule } from './partners/partners.module';
import { BomsModule } from './boms/boms.module';
import { DelegationModule } from './delegation/delegation.module';
import { SnapshotModule } from './snapshot/snapshot.module';
import { OrgModule } from './org/org.module';

@Module({
  imports: [
    PrismaModule,
    CommonModule,
    ItemsModule,
    PartnersModule,
    BomsModule,
    DelegationModule,
    SnapshotModule,
    OrgModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: AxJwtGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
})
export class AppModule {}
