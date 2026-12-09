// P9 AI-assistant 상태·질의·본인 대화 조회. 질의는 모든 QMS 역할에 열고 기록 범위는 서비스가 역할별로 좁힌다.
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { AskDto, DraftDto, InsightDto } from "./assistant.dto";
import type { DraftKind } from "./assistant.policy";
import { AssistantService } from "./assistant.service";

const uuid = new ParseUUIDPipe();
const ANY = ["qms:inspector", "qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller()
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Get("assistant/status") @RequireQmsRole(...ANY) status() { return this.assistant.status(); }
  @Post("assistant/questions") @RequireQmsRole(...ANY) ask(@Req() r: AuthenticatedRequest, @Body() d: AskDto) { return this.assistant.ask(actorContext(r), d.question); }
  @Get("assistant/conversations") @RequireQmsRole(...ANY) list(@Req() r: AuthenticatedRequest) { return this.assistant.list(actorContext(r)); }
  @Get("assistant/conversations/:id") @RequireQmsRole(...ANY) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.assistant.get(actorContext(r), id); }
  // DEC-QMS-WEB-047 초안·해석·사용 표시.
  @Post("assistant/drafts") @RequireQmsRole(...ANY) draft(@Req() r: AuthenticatedRequest, @Body() d: DraftDto) { return this.assistant.draft(actorContext(r), d.kind as DraftKind, d.situation); }
  @Post("assistant/insights") @RequireQmsRole(...ANY) insight(@Req() r: AuthenticatedRequest, @Body() d: InsightDto) { return this.assistant.insight(actorContext(r), d); }
  @Post("assistant/conversations/:id/use") @RequireQmsRole(...ANY) use(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.assistant.markUsed(actorContext(r), id); }
}
