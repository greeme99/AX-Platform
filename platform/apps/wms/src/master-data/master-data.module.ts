// MDM 소비 Projection과 내부 Event Endpoint를 구성한다.
import { Module } from "@nestjs/common";
import { ItemReferenceConsumer } from "./item-reference.consumer";
import { ItemReferenceEventsController } from "./item-reference-events.controller";
@Module({ controllers: [ItemReferenceEventsController], providers: [ItemReferenceConsumer], exports: [ItemReferenceConsumer] })
export class MasterDataModule {}
