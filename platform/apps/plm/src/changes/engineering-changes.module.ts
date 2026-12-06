// G2-3 Engineering Change(ECR/ECO) 수직기능 모듈을 구성한다.
import { Module } from "@nestjs/common";
import { CommonModule } from "../common/common.module";
import { EngineeringChangesController } from "./engineering-changes.controller";
import { EngineeringChangesService } from "./engineering-changes.service";

@Module({
  imports: [CommonModule],
  controllers: [EngineeringChangesController],
  providers: [EngineeringChangesService],
  exports: [EngineeringChangesService],
})
export class EngineeringChangeModule {}
