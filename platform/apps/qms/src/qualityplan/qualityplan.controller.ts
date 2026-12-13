// P8 PFMEA·관리계획·초도품 검사 Operation을 서비스에 연결한다. 작성 qms:engineer, 검토 qms:reviewer, 승인 qms:approver, FAI 측정은 engineer·inspector.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { ReviewDto } from "../quality/quality.dto";
import { CreateControlPlanDto, CreateFaiDto, CreatePfmeaDto, FaiMeasureDto, FaiQueryDto, FaiRejectDto, FaiSubmitDto, PlanQueryDto, UpdateControlPlanDto, UpdatePfmeaDto } from "./qualityplan.dto";
import { QualityPlanService } from "./qualityplan.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller()
export class QualityPlanController {
  constructor(private readonly plans: QualityPlanService) {}

  @Get("pfmeas") @RequireQmsRole(...READERS) listPfmeas(@Req() r: AuthenticatedRequest, @Query() q: PlanQueryDto) { return this.plans.listPfmeas(actorContext(r), q); }
  @Post("pfmeas") @RequireQmsRole("qms:engineer") createPfmea(@Req() r: AuthenticatedRequest, @Body() d: CreatePfmeaDto) { return this.plans.createPfmea(actorContext(r), d); }
  @Get("pfmeas/:id") @RequireQmsRole(...READERS) getPfmea(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.plans.getPfmea(actorContext(r), id); }
  @Patch("pfmeas/:id") @RequireQmsRole("qms:engineer") updatePfmea(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdatePfmeaDto) { return this.plans.updatePfmea(actorContext(r), id, v, d); }
  @Post("pfmeas/:id/submit") @RequireQmsRole("qms:engineer") submitPfmea(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.plans.submitPfmea(actorContext(r), id, v); }
  @Post("pfmeas/:id/review") @RequireQmsRole("qms:reviewer") reviewPfmea(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: ReviewDto) { return this.plans.reviewPfmea(actorContext(r), id, v, d.result === "APPROVED"); }
  @Post("pfmeas/:id/activate") @RequireQmsRole("qms:approver") activatePfmea(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.plans.activatePfmea(actorContext(r), id, v); }

  @Get("control-plans") @RequireQmsRole(...READERS) listPlans(@Req() r: AuthenticatedRequest, @Query() q: PlanQueryDto) { return this.plans.listControlPlans(actorContext(r), q); }
  @Post("control-plans") @RequireQmsRole("qms:engineer") createPlan(@Req() r: AuthenticatedRequest, @Body() d: CreateControlPlanDto) { return this.plans.createControlPlan(actorContext(r), d); }
  @Get("control-plans/:id") @RequireQmsRole(...READERS) getPlan(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.plans.getControlPlan(actorContext(r), id); }
  @Patch("control-plans/:id") @RequireQmsRole("qms:engineer") updatePlan(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateControlPlanDto) { return this.plans.updateControlPlan(actorContext(r), id, v, d); }
  @Post("control-plans/:id/submit") @RequireQmsRole("qms:engineer") submitPlan(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.plans.submitControlPlan(actorContext(r), id, v); }
  @Post("control-plans/:id/review") @RequireQmsRole("qms:reviewer") reviewPlan(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: ReviewDto) { return this.plans.reviewControlPlan(actorContext(r), id, v, d.result === "APPROVED"); }
  @Post("control-plans/:id/activate") @RequireQmsRole("qms:approver") activatePlan(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.plans.activateControlPlan(actorContext(r), id, v); }

  @Get("first-article-inspections") @RequireQmsRole(...READERS) listFais(@Req() r: AuthenticatedRequest, @Query() q: FaiQueryDto) { return this.plans.listFais(actorContext(r), q); }
  @Post("first-article-inspections") @RequireQmsRole("qms:engineer") createFai(@Req() r: AuthenticatedRequest, @Body() d: CreateFaiDto) { return this.plans.createFai(actorContext(r), d); }
  @Get("first-article-inspections/:id") @RequireQmsRole(...READERS) getFai(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.plans.getFai(actorContext(r), id); }
  @Post("first-article-inspections/:id/measurements") @RequireQmsRole("qms:engineer", "qms:inspector") measureFai(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: FaiMeasureDto) { return this.plans.measureFai(actorContext(r), id, v, d); }
  @Post("first-article-inspections/:id/submit") @RequireQmsRole("qms:engineer", "qms:inspector") submitFai(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: FaiSubmitDto) { return this.plans.submitFai(actorContext(r), id, v, d); }
  @Post("first-article-inspections/:id/approve") @RequireQmsRole("qms:approver") approveFai(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.plans.approveFai(actorContext(r), id, v); }
  @Post("first-article-inspections/:id/reject") @RequireQmsRole("qms:approver") rejectFai(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: FaiRejectDto) { return this.plans.rejectFai(actorContext(r), id, v, d); }
}
