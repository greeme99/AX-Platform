// R1.2/R1.3 환경규제(RoHS/REACH) 및 EOL·공용부품 모듈을 구성한다.
import { Module } from "@nestjs/common";
import { CommonModule } from "../common/common.module";
import { ComplianceController } from "./compliance.controller";
import { ComplianceService } from "./compliance.service";

@Module({
  imports: [CommonModule],
  controllers: [ComplianceController],
  providers: [ComplianceService],
  exports: [ComplianceService],
})
export class ComplianceModule {}
