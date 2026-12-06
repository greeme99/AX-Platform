// ERP MDM 기준정보 동기화 모듈 — 품목 Projection 및 거래처·CRM 연쇄 발행을 등록한다(ADR-025).
import { Module } from '@nestjs/common';
import { MdmSyncController } from './mdm-sync.controller';
import { MdmSyncConsumer } from './mdm-sync.consumer';

@Module({
  controllers: [MdmSyncController],
  providers: [MdmSyncConsumer],
  exports: [MdmSyncConsumer],
})
export class MdmSyncModule {}
