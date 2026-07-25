// 입고 수직기능과 Transactional Outbox 의존성을 구성한다.
import { Module } from "@nestjs/common";
import { CommonModule } from "../common/common.module";
import { GoodsReceiptController } from "./goods-receipt.controller";
import { GoodsReceiptService } from "./goods-receipt.service";
@Module({ imports: [CommonModule], controllers: [GoodsReceiptController], providers: [GoodsReceiptService] })
export class InboundModule {}
