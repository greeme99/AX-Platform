// Event Archive 부트스트랩 — URI 버저닝(/api/v1), 검증 파이프, RFC 9457 오류 필터. 포트 4050.
import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ProblemDetailsFilter } from './common/problem-details.filter';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  // whitelist: true 로 봉투 밖 필드를 떨어내되, forbidNonWhitelisted는 쓰지 않는다
  // — CloudEvent가 datacontenttype 등 추가 필드를 실어와도 수집이 막히면 안 된다(26 §3).
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new ProblemDetailsFilter());

  const port = process.env.PORT ? Number(process.env.PORT) : 4050;
  await app.listen(port);
}

void bootstrap();
