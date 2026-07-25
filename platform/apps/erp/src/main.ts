// ERP Core 부트스트랩 — URI 버저닝(/api/v1), 검증 파이프, RFC 9457 필터, Outbox 릴레이.
import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ProblemDetailsFilter } from './common/problem-details.filter';
import { OutboxRelay } from './common/outbox-relay';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new ProblemDetailsFilter());

  const relay = app.get(OutboxRelay);
  const intervalMs = process.env.OUTBOX_RELAY_MS ? Number(process.env.OUTBOX_RELAY_MS) : 2000;
  setInterval(() => {
    void relay.drain().catch(() => undefined);
  }, intervalMs);

  const port = process.env.PORT ? Number(process.env.PORT) : 4020;
  await app.listen(port);
}

void bootstrap();
