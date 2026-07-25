// Warehouse·Location·Stock 조회 기능을 구성한다.
import { Module } from "@nestjs/common";
import { CommonModule } from "../common/common.module";
import { InventoryControlController } from "./inventory-control.controller";
import { InventoryControlService } from "./inventory-control.service";
import { InventoryController } from "./inventory.controller";
import { InventoryService } from "./inventory.service";
@Module({ imports: [CommonModule], controllers: [InventoryController, InventoryControlController], providers: [InventoryService, InventoryControlService], exports: [InventoryService] })
export class InventoryModule {}
