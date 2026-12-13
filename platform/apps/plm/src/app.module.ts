// AX-PLM 공통 인프라와 승인된 업무 수직기능을 구성하는 루트 모듈이다.
import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { PlmAuthGuard } from "./auth/plm-auth.guard";
import { EngineeringChangeModule } from "./changes/engineering-changes.module";
import { CommonModule } from "./common/common.module";
import { ComplianceModule } from "./compliance/compliance.module";
import { IdempotencyInterceptor } from "./common/idempotency.interceptor";
import { ProblemDetailsFilter } from "./common/problem-details.filter";
import { EngineeringDocumentsModule } from "./documents/engineering-documents.module";
import { HealthController } from "./health.controller";
import { RdmIntegrationController } from "./integration/rdm-integration.controller";
import { PrismaModule } from "./prisma/prisma.module";
import { ProductsModule } from "./products/products.module";
import { StructuresModule } from "./structures/structures.module";

@Module({
  imports: [PrismaModule, CommonModule, ProductsModule, StructuresModule, EngineeringChangeModule, EngineeringDocumentsModule, ComplianceModule],
  controllers: [HealthController, RdmIntegrationController],
  providers: [
    { provide: APP_GUARD, useClass: PlmAuthGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
  ],
})
export class AppModule {}
