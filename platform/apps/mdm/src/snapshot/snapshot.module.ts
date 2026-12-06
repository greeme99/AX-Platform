// MDM 스냅샷 Pull 조회 모듈 — 초기 부트스트랩 및 정합성 대사 API를 등록한다(ADR-025).
import { Module } from '@nestjs/common';
import { SnapshotController } from './snapshot.controller';

@Module({
  controllers: [SnapshotController],
})
export class SnapshotModule {}
