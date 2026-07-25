// Product Revision의 EBOM 수직기능을 구성한다.
import { Module } from "@nestjs/common";
import { CommonModule } from "../common/common.module";
import { StructuresController } from "./structures.controller";
import { StructuresService } from "./structures.service";

@Module({
  imports: [CommonModule],
  controllers: [StructuresController],
  providers: [StructuresService],
})
export class StructuresModule {}
