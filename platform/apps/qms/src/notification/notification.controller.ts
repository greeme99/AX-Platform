// P10 알림 상태·발송 이력 조회와 실패 건 재발송. 조회는 열람 역할, 재발송은 qms:approver.
import { Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { DeliveryQueryDto } from "./notification.dto";
import { NotificationService } from "./notification.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller("notifications")
export class NotificationController {
  constructor(private readonly notifications: NotificationService) {}

  @Get("status") @RequireQmsRole(...READERS) status() { return this.notifications.status(); }
  @Get("deliveries") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: DeliveryQueryDto) { return this.notifications.list(actorContext(r), q); }
  @Post("deliveries/:id/resend") @RequireQmsRole("qms:approver") resend(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.notifications.resend(actorContext(r), id); }
}
