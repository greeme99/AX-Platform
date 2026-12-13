// ERP Core 루트 모듈 — 전역 인증 Guard·Idempotency 인터셉터 + 도메인 모듈.
import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { CommonModule } from './common/common.module';
import { IdempotencyInterceptor } from './common/idempotency.interceptor';
import { AxJwtGuard } from './auth/ax-jwt.guard';
import { HealthController } from './health.controller';
import { CustomersModule } from './customers/customers.module';
import { SalesOrdersModule } from './sales-orders/sales-orders.module';
import { FulfillmentModule } from './fulfillment/fulfillment.module';
import { BillingModule } from './billing/billing.module';
import { MdmSyncModule } from './mdm-sync/mdm-sync.module';

@Module({
  imports: [
    PrismaModule,
    CommonModule,
    CustomersModule,
    SalesOrdersModule,
    FulfillmentModule,
    BillingModule,
    MdmSyncModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: AxJwtGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
})
export class AppModule {}
