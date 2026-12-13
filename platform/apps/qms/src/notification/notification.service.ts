// 알림 상태·이력 조회와 실패 건 수동 재발송(감사 기록)을 처리한다(P10, DEC-QMS-WEB-036). 이력은 본인 회사 것만 본다.
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import { enabledChannels, loadNotifyConfig } from "./notification.channels";
import type { DeliveryQueryDto } from "./notification.dto";
import { CHANNELS } from "./notification.policy";

@Injectable()
export class NotificationService {
  private readonly config = loadNotifyConfig();
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  status() {
    const on = enabledChannels(this.config);
    return { channels: CHANNELS.map((channel) => ({ channel, enabled: on.includes(channel) })), events: this.config.events, digestHour: this.config.digestHour };
  }

  list(actor: ActorContext, q: DeliveryQueryDto) {
    return this.prisma.notificationDelivery.findMany({
      where: { companyCode: actor.companyCode, status: q.status, channel: q.channel }, orderBy: { createdAt: "desc" }, take: 100,
      select: { id: true, key: true, eventType: true, channel: true, status: true, attempts: true, nextAttemptAt: true, lastError: true, recordRef: true, message: true, sentAt: true, createdAt: true },
    });
  }

  // FAILED만 PENDING으로 되돌린다. 상태 조건부 갱신이라 동시 재발송도 한 번만 성공한다.
  resend(actor: ActorContext, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.notificationDelivery.findFirst({ where: { id, companyCode: actor.companyCode }, select: { status: true, key: true, channel: true } });
      if (!row) throw new NotFoundException("Notification delivery not found");
      const result = await tx.notificationDelivery.updateMany({ where: { id, companyCode: actor.companyCode, status: "FAILED" }, data: { status: "PENDING", attempts: 0, nextAttemptAt: new Date(), lastError: null } });
      if (result.count !== 1) throw new ConflictException(`Delivery is ${row.status}, only FAILED can be resent`);
      await this.platform.audit(actor, "RESEND", "NotificationDelivery", id, row.key, tx, { before: { status: "FAILED" }, after: { status: "PENDING", channel: row.channel } });
      return { id, status: "PENDING" };
    });
  }
}
