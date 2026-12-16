// P10 알림 상태·발송 이력 조회와 실패 건 재발송. 조회는 열람 역할, 재발송은 qms:approver.
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { DeliveryQueryDto, DeliverySummaryQueryDto, SetSubscriptionsDto } from "./notification.dto";
import { NotificationService } from "./notification.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller("notifications")
export class NotificationController {
  constructor(private readonly notifications: NotificationService) {}

  @Get("status") @RequireQmsRole(...READERS) status() { return this.notifications.status(); }
  @Get("deliveries") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: DeliveryQueryDto) { return this.notifications.list(actorContext(r), q); }
  @Get("deliveries/summary") @RequireQmsRole(...READERS) summary(@Req() r: AuthenticatedRequest, @Query() q: DeliverySummaryQueryDto) { return this.notifications.summary(actorContext(r), q); }
  @Get("subscriptions/me") @RequireQmsRole(...READERS) mySubscriptions(@Req() r: AuthenticatedRequest) { return this.notifications.mySubscriptions(actorContext(r)); }
  @Put("subscriptions/me") @RequireQmsRole(...READERS) setMySubscriptions(@Req() r: AuthenticatedRequest, @Body() d: SetSubscriptionsDto) { return this.notifications.setMySubscriptions(actorContext(r), d); }
  @Get("subscriptions/summary") @RequireQmsRole("qms:approver") subscriptionSummary(@Req() r: AuthenticatedRequest) { return this.notifications.subscriptionSummary(actorContext(r)); }
  @Post("deliveries/:id/resend") @RequireQmsRole("qms:approver") resend(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.notifications.resend(actorContext(r), id); }
}
