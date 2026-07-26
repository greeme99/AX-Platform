// AX-CRM 공통 인프라와 영업·서비스·통합 수직기능을 구성한다.
import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { CrmAuthGuard } from "./auth/crm-auth";
import { ArchiveRelay } from "./common/archive-relay.service";
import { IdempotencyInterceptor, PlatformService, ProblemDetailsFilter } from "./common/platform";
import { CrmController } from "./crm/crm.controller";
import { CrmService } from "./crm/crm.service";
import { HealthController } from "./health.controller";
import { IntegrationController } from "./integration/integration.controller";
import { IntegrationService } from "./integration/integration.service";
import { PrismaModule } from "./prisma/prisma";

@Module({
  imports: [PrismaModule],
  controllers: [HealthController, CrmController, IntegrationController],
  providers: [ArchiveRelay, PlatformService, CrmService, IntegrationService, { provide: APP_GUARD, useClass: CrmAuthGuard }, { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor }, { provide: APP_FILTER, useClass: ProblemDetailsFilter }],
})
export class AppModule {}
