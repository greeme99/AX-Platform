// AX-QMS NestJS 진입점과 전역 Validation 규약을 구성한다.
import "reflect-metadata";
import { Logger, ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { ArchiveRelay } from "./common/archive-relay.service";
import { OutboxRelay } from "./common/outbox-relay.service";
import { loadAppConfig } from "./config/app-config";

async function bootstrap() {
  const config = loadAppConfig(); const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix("api/v1"); app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  const archive = app.get(ArchiveRelay); setInterval(() => void archive.flushBatch(), config.outboxRelayIntervalMs).unref();
  const outbox = app.get(OutboxRelay); setInterval(() => void outbox.flushBatch(), config.outboxRelayIntervalMs).unref();
  await app.listen(config.port); Logger.log(`AX-QMS listening on port ${config.port}`, "Bootstrap");
}
void bootstrap();
