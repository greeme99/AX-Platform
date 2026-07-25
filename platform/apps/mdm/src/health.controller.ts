// 헬스체크 — 인증 예외(@Public). Gateway·오케스트레이터 프로브용.
import { Controller, Get } from '@nestjs/common';
import { Public } from './auth/public.decorator';

@Controller('health')
export class HealthController {
  @Public()
  @Get()
  check(): { status: string } {
    return { status: 'ok' };
  }
}
