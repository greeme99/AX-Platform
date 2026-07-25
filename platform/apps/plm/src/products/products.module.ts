// Product·Revision G2-1 수직기능을 구성한다.
import { Module } from "@nestjs/common";
import { CommonModule } from "../common/common.module";
import { ProductsController } from "./products.controller";
import { ProductsService } from "./products.service";
import { RevisionsController } from "./revisions.controller";
import { RevisionsService } from "./revisions.service";

@Module({
  imports: [CommonModule],
  controllers: [ProductsController, RevisionsController],
  providers: [ProductsService, RevisionsService],
})
export class ProductsModule {}
