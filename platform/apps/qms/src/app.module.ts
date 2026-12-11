// AX-QMS 공통 인프라와 Quality-to-Resolution 수직기능을 구성한다.
import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { QmsAuthGuard } from "./auth/qms-auth";
import { ArchiveRelay } from "./common/archive-relay.service";
import { OutboxRelay } from "./common/outbox-relay.service";
import { IdempotencyInterceptor, PlatformService, ProblemDetailsFilter } from "./common/platform";
import { HealthController } from "./health.controller";
import { QmsEventsController } from "./integration/qms-events.controller";
import { PrismaModule } from "./prisma/prisma";
import { QualityController } from "./quality/quality.controller";
import { QualityService } from "./quality/quality.service";

@Module({
  imports: [PrismaModule], controllers: [HealthController, QualityController, QmsEventsController],
  providers: [ArchiveRelay, OutboxRelay, PlatformService, QualityService, { provide: APP_GUARD, useClass: QmsAuthGuard }, { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor }, { provide: APP_FILTER, useClass: ProblemDetailsFilter }],
})
export class AppModule {}
