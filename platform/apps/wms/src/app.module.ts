// AX-WMS G1 루트 모듈. 도메인 모듈은 G2 승인 수직기능부터 추가한다.
import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { WmsAuthGuard } from "./auth/wms-auth.guard";
import { CommonModule } from "./common/common.module";
import { IdempotencyInterceptor } from "./common/idempotency.interceptor";
import { ProblemDetailsFilter } from "./common/problem-details.filter";
import { HealthController } from "./health.controller";
import { OutboundModule } from "./outbound/outbound.module";
import { InventoryModule } from "./inventory/inventory.module";
import { InboundModule } from "./inbound/inbound.module";
import { PreviewController } from "./preview.controller";
import { MasterDataModule } from "./master-data/master-data.module";
import { PrismaModule } from "./prisma/prisma.module";

@Module({
  imports: [PrismaModule, CommonModule, MasterDataModule, InventoryModule, InboundModule, OutboundModule],
  controllers: [HealthController, PreviewController],
  providers: [
    { provide: APP_GUARD, useClass: WmsAuthGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
  ],
})
export class AppModule {}
