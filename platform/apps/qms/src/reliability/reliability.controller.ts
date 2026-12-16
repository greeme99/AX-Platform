// P12 신뢰성 시험 Operation을 서비스에 연결한다. 작성 qms:engineer, 승인·반려 qms:approver, 결과 등록 engineer·inspector(현장 시험자), 열람은 READERS + inspector.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CreateReliabilityPlanDto, CreateReliabilityResultDto, FailureParetoQueryDto, RejectReliabilityPlanDto, ReliabilityDueQueryDto, ReliabilityPlanQueryDto, UpdateReliabilityPlanDto, CreateFieldFailureDto, FieldFailureQueryDto, FieldStatsQueryDto, WeibullQueryDto } from "./reliability.dto";
import { ReliabilityService } from "./reliability.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer", "qms:inspector"] as const;

@Controller()
export class ReliabilityController {
  constructor(private readonly svc: ReliabilityService) {}

  @Get("reliability-plans") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: ReliabilityPlanQueryDto) { return this.svc.list(actorContext(r), q); }
  @Post("reliability-plans") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateReliabilityPlanDto) { return this.svc.create(actorContext(r), d); }
  // 정적 경로(due)는 :id보다 먼저 선언한다.
  @Get("reliability-plans/due") @RequireQmsRole(...READERS) due(@Req() r: AuthenticatedRequest, @Query() q: ReliabilityDueQueryDto) { return this.svc.due(actorContext(r), q); }
  @Get("reliability-plans/:id") @RequireQmsRole(...READERS) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.svc.getPlan(actorContext(r), id); }
  @Patch("reliability-plans/:id") @RequireQmsRole("qms:engineer") update(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateReliabilityPlanDto) { return this.svc.update(actorContext(r), id, v, d); }
  @Post("reliability-plans/:id/submit") @RequireQmsRole("qms:engineer") submit(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.svc.submit(actorContext(r), id, v); }
  @Post("reliability-plans/:id/approve") @RequireQmsRole("qms:approver") approve(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.svc.approve(actorContext(r), id, v); }
  @Post("reliability-plans/:id/reject") @RequireQmsRole("qms:approver") reject(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: RejectReliabilityPlanDto) { return this.svc.reject(actorContext(r), id, v, d); }
  @Get("reliability-plans/:id/results") @RequireQmsRole(...READERS) results(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.svc.listResults(actorContext(r), id); }
  @Post("reliability-plans/:id/results") @RequireQmsRole("qms:engineer", "qms:inspector") addResult(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: CreateReliabilityResultDto) { return this.svc.addResult(actorContext(r), id, d); }
  @Get("reliability/field-failures") @RequireQmsRole(...READERS) fieldFailures(@Req() r: AuthenticatedRequest, @Query() q: FieldFailureQueryDto) { return this.svc.listFieldFailures(actorContext(r), q); }
  @Get("reliability/field-failures/stats") @RequireQmsRole(...READERS) fieldStats(@Req() r: AuthenticatedRequest, @Query() q: FieldStatsQueryDto) { return this.svc.fieldStats(actorContext(r), q); }
  @Get("reliability/field-failures/weibull") @RequireQmsRole(...READERS) weibull(@Req() r: AuthenticatedRequest, @Query() q: WeibullQueryDto) { return this.svc.weibull(actorContext(r), q); }
  @Post("reliability/field-failures") @RequireQmsRole("qms:engineer") createFieldFailure(@Req() r: AuthenticatedRequest, @Body() d: CreateFieldFailureDto) { return this.svc.createFieldFailure(actorContext(r), d); }
  @Get("reliability/failure-pareto") @RequireQmsRole(...READERS) pareto(@Req() r: AuthenticatedRequest, @Query() q: FailureParetoQueryDto) { return this.svc.failurePareto(actorContext(r), q); }
}
