// P3 ISO 2859-1 샘플링 4개 Operation(계획 미리보기·전환 상태 목록·수동 전환·검사 주기)을 샘플링 서비스에 연결한다.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { PlanQueryDto, ScheduleQueryDto, StateQueryDto, TransitionDto } from "./sampling.dto";
import { SamplingService } from "./sampling.service";

@Controller()
export class SamplingController {
  constructor(private readonly sampling: SamplingService) {}

  @Get("sampling/plan") plan(@Query() q: PlanQueryDto) { return this.sampling.preview(q); }
  @Get("sampling/schedule") schedule(@Req() r: AuthenticatedRequest, @Query() q: ScheduleQueryDto) { return this.sampling.schedule(actorContext(r), q); }
  @Get("sampling-states") states(@Req() r: AuthenticatedRequest, @Query() q: StateQueryDto) { return this.sampling.listStates(actorContext(r), q); }
  @Post("sampling-states/:id/transition") @RequireQmsRole("qms:engineer") transition(@Req() r: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string, @Headers("if-match-version") v: string, @Body() d: TransitionDto) { return this.sampling.transition(actorContext(r), id, v, d.to, d.reason); }
}
