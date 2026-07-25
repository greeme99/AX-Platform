// Events 모듈 — 수집·조회 엔드포인트.
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { EventLogController } from './event-log.controller';
import { EventLogService } from './event-log.service';

@Module({
  imports: [PrismaModule],
  controllers: [EventLogController],
  providers: [EventLogService],
})
export class EventsModule {}
