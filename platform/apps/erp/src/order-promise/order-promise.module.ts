// 납기약속 모듈 — AvailabilityPort를 제공한다(현재 스텁, 후속 실 어댑터).
import { Module } from '@nestjs/common';
import { AVAILABILITY_PORT } from './availability.port';
import { StubAvailabilityAdapter } from './stub-availability.adapter';

@Module({
  providers: [{ provide: AVAILABILITY_PORT, useClass: StubAvailabilityAdapter }],
  exports: [AVAILABILITY_PORT],
})
export class OrderPromiseModule {}
