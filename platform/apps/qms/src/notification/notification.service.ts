// 알림 상태·이력 조회와 실패 건 수동 재발송(감사 기록)을 처리한다(P10, DEC-QMS-WEB-036). 이력은 본인 회사 것만 본다.
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import { enabledChannels, loadNotifyConfig } from "./notification.channels";
import type { DeliveryQueryDto, SetSubscriptionsDto } from "./notification.dto";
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

  // DEC-QMS-WEB-056-1. 본인 구독 목록·저장(upsert, 이벤트×채널 단위). 저장은 감사 기록을 남긴다.
  mySubscriptions(actor: ActorContext) {
    return this.prisma.notificationSubscription.findMany({ where: { companyCode: actor.companyCode, userId: actor.actorId }, orderBy: [{ eventType: "asc" }, { channel: "asc" }], select: { eventType: true, channel: true, enabled: true, updatedAt: true } });
  }

  async setMySubscriptions(actor: ActorContext, dto: SetSubscriptionsDto) {
    const keys = dto.items.map((i) => `${i.eventType}|${i.channel}`);
    if (new Set(keys).size !== keys.length) throw new UnprocessableEntityException("Duplicate eventType/channel in items");
    await this.prisma.$transaction(async (tx) => {
      for (const i of dto.items) {
        await tx.notificationSubscription.upsert({
          where: { companyCode_userId_eventType_channel: { companyCode: actor.companyCode, userId: actor.actorId, eventType: i.eventType, channel: i.channel } },
          create: { id: uuidv7(), companyCode: actor.companyCode, userId: actor.actorId, eventType: i.eventType, channel: i.channel, enabled: i.enabled },
          update: { enabled: i.enabled },
        });
      }
      await this.platform.audit(actor, "UPDATE", "NotificationSubscription", actor.actorId, `${dto.items.length} items`, tx, { after: { enabled: dto.items.filter((i) => i.enabled).length, disabled: dto.items.filter((i) => !i.enabled).length } });
    });
    return this.mySubscriptions(actor);
  }

  // 회사 구독 현황: 구독 행이 없으면 LEGACY_BROADCAST, 있으면 SUBSCRIPTION과 이벤트×채널별 활성 구독자 수.
  async subscriptionSummary(actor: ActorContext) {
    const rows = await this.prisma.notificationSubscription.groupBy({ by: ["eventType", "channel"], where: { companyCode: actor.companyCode, enabled: true }, _count: { _all: true } });
    const any = await this.prisma.notificationSubscription.count({ where: { companyCode: actor.companyCode } });
    return { mode: any === 0 ? "LEGACY_BROADCAST" : "SUBSCRIPTION", items: rows.map((r) => ({ eventType: r.eventType, channel: r.channel, subscribers: r._count._all })).sort((a, b) => a.eventType.localeCompare(b.eventType) || a.channel.localeCompare(b.channel)) };
  }
}
