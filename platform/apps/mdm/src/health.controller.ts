// 헬스체크 — 인증 예외(@Public). Gateway·오케스트레이터 프로브용.
import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from './auth/public.decorator';
import { PrismaService } from './prisma/prisma.service';

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Get()
  check(): { status: string } {
    return { status: 'ok' };
  }

  // 준비성 프로브 — DB 연결까지 확인한다. archive·qms와 동일 컨벤션.
  @Public()
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response): Promise<{ status: string }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: 'ready' };
    } catch {
      res.status(503);
      return { status: 'not_ready' };
    }
  }
}
