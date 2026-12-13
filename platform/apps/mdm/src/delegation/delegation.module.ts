// 위임(Delegation) 모듈 — 타 도메인이 MDM 원장에 투영을 요청하는 내부 경로만 담는다 (ADR-023).
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CommonModule } from '../common/common.module';
import { ItemProjectionController } from './item-projection.controller';
import { ItemProjectionService } from './item-projection.service';
import { BomProjectionController } from './bom-projection.controller';
import { BomProjectionService } from './bom-projection.service';

@Module({
  imports: [PrismaModule, CommonModule],
  controllers: [ItemProjectionController, BomProjectionController],
  providers: [ItemProjectionService, BomProjectionService],
})
export class DelegationModule {}
