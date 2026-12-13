// G2-4 Engineering Document 메타데이터 및 특별특성(R4) 모듈을 구성한다.
import { Module } from "@nestjs/common";
import { CommonModule } from "../common/common.module";
import { EngineeringDocumentsController } from "./engineering-documents.controller";
import { EngineeringDocumentsService } from "./engineering-documents.service";

@Module({
  imports: [CommonModule],
  controllers: [EngineeringDocumentsController],
  providers: [EngineeringDocumentsService],
  exports: [EngineeringDocumentsService],
})
export class EngineeringDocumentsModule {}
