// AX-QMS NestJS 진입점과 전역 Validation 규약을 구성한다.
import "reflect-metadata";
import { Logger, ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { ArchiveRelay } from "./common/archive-relay.service";
import { requestContextMiddleware } from "./common/request-context.middleware";
import { NotificationRelay } from "./notification/notification.relay";
import { SupplierMessageRelay } from "./supplier/message.relay";
import { OutboxRelay } from "./common/outbox-relay.service";
import { SlaAlertService } from "./customer/sla-alert.service";
import { TrainingAlertService } from "./training/training-alert.service";
import { loadAppConfig } from "./config/app-config";

async function bootstrap() {
  const config = loadAppConfig(); const app = await NestFactory.create(AppModule);
  app.use((req: Parameters<typeof requestContextMiddleware>[0], res: Parameters<typeof requestContextMiddleware>[1], next: Parameters<typeof requestContextMiddleware>[2]) => requestContextMiddleware(req, res, next)); // O3: X-Request-Id·구조화 접근 로그(B-PC 이식, DEC-QMS-WEB-042)
  app.setGlobalPrefix("api/v1"); app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  const archive = app.get(ArchiveRelay); setInterval(() => void archive.flushBatch(), config.outboxRelayIntervalMs).unref();
  const outbox = app.get(OutboxRelay); setInterval(() => void outbox.flushBatch(), config.outboxRelayIntervalMs).unref();
  await app.listen(config.port); Logger.log(`AX-QMS listening on port ${config.port}`, "Bootstrap");
  // Prisma 연결(listen 중 onModuleInit)이 끝난 뒤에 알림 폴링을 시작한다.
  const notify = app.get(NotificationRelay); setInterval(() => void notify.tick(), notify.pollMs).unref();
  const supplierMail = app.get(SupplierMessageRelay); setInterval(() => void supplierMail.tick(), supplierMail.pollMs).unref();
  const slaAlerts = app.get(SlaAlertService); setInterval(() => void slaAlerts.tick(), slaAlerts.pollMs).unref();
  const trainingAlerts = app.get(TrainingAlertService); setInterval(() => void trainingAlerts.tick(), 60_000).unref();
}
void bootstrap();
