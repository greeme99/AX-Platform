// AX-PLM NestJS 진입점과 전역 Platform 규약을 구성한다.
import "reflect-metadata";
import { Logger, ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { OutboxRelay } from "./common/outbox-relay.service";
import { loadAppConfig } from "./config/app-config";

async function bootstrap(): Promise<void> {
  const config = loadAppConfig();
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix("api/v1");
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );

  const relay = app.get(OutboxRelay);
  setInterval(() => void relay.flushBatch(), config.outboxRelayIntervalMs).unref();

  await app.listen(config.port);
  Logger.log(`AX-PLM listening on port ${config.port}`, "Bootstrap");
}

void bootstrap();
