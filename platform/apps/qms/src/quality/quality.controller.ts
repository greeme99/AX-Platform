// 승인된 OpenAPI 32개 Operation을 QMS Aggregate 서비스에 연결한다.
import { Body, Controller, ForbiddenException, Get, Headers, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole, tokenAzp } from "../auth/qms-auth";
import { AnalysisDto, CloseDto, CommentDto, CompleteActionDto, CompleteLotDto, ContainmentDto, CreateActionDto, CreateCapaDto, CreateLotDto, CreateNcrDto, CreateSpecificationDto, DispositionDto, EffectivenessDto, MeasurementDto, ReviewDto, UpdateCapaDto, UpdateSpecificationDto } from "./quality.dto";
import { QualityService } from "./quality.service";

@Controller()
export class QualityController {
  constructor(private readonly quality: QualityService) {}
  private actor(req: AuthenticatedRequest) { return actorContext(req); }

  @Get("inspection-specifications") listSpecs(@Req() r: AuthenticatedRequest, @Query("status") s?: string, @Query("productId") p?: string) { return this.quality.listSpecifications(this.actor(r), s, p); }
  @Post("inspection-specifications") @RequireQmsRole("qms:engineer") createSpec(@Req() r: AuthenticatedRequest, @Body() d: CreateSpecificationDto) { return this.quality.createSpecification(this.actor(r), d); }
  @Get("inspection-specifications/:id") getSpec(@Req() r: AuthenticatedRequest, @Param("id") id: string) { return this.quality.getSpecification(this.actor(r), id); }
  @Patch("inspection-specifications/:id") @RequireQmsRole("qms:engineer") updateSpec(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: UpdateSpecificationDto) { return this.quality.updateSpecification(this.actor(r), id, v, d); }
  @Post("inspection-specifications/:id/submit") @RequireQmsRole("qms:engineer") submitSpec(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string) { return this.quality.submitSpecification(this.actor(r), id, v); }
  @Post("inspection-specifications/:id/review") @RequireQmsRole("qms:reviewer") reviewSpec(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: ReviewDto) { return this.quality.reviewSpecification(this.actor(r), id, v, d.result === "APPROVED"); }
  @Post("inspection-specifications/:id/activate") @RequireQmsRole("qms:approver") activateSpec(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() _d: CommentDto) { return this.quality.activateSpecification(this.actor(r), id, v); }
  @Post("inspection-specifications/:id/emergency-withdraw") @RequireQmsRole("qms:approver") withdrawSpec(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: CommentDto) { return this.quality.emergencyWithdrawSpecification(this.actor(r), id, v, d.comment); }

  @Get("inspection-lots") listLots(@Req() r: AuthenticatedRequest, @Query("status") s?: string, @Query("productId") p?: string, @Query("workCenter") w?: string) { return this.quality.listLots(this.actor(r), s, p, w); }
  @Post("inspection-lots") @RequireQmsRole("qms:inspector") createLot(@Req() r: AuthenticatedRequest, @Body() d: CreateLotDto) {
    if (d.mesCorrelation || (d.sourceReference?.sourceSystem === "MES" && d.sourceReference?.referenceType === "PRODUCTION_RESULT")) {
      const allowed = process.env.QMS_MES_CLIENT_AZP?.trim();
      const token = r.headers.authorization?.startsWith("Bearer ") ? r.headers.authorization.slice(7) : undefined;
      if (!r.claims || !allowed || !token || tokenAzp(token) !== allowed) throw new ForbiddenException("Verified MES service client is required for production-result correlation");
    }
    return this.quality.createLot(this.actor(r), d);
  }
  @Get("inspection-lots/:id") getLot(@Req() r: AuthenticatedRequest, @Param("id") id: string) { return this.quality.getLot(this.actor(r), id); }
  @Post("inspection-lots/:id/start") @RequireQmsRole("qms:inspector") startLot(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() _d: CommentDto) { return this.quality.startLot(this.actor(r), id, v); }
  @Post("inspection-lots/:id/measurements") @RequireQmsRole("qms:inspector") measure(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: MeasurementDto) { return this.quality.measure(this.actor(r), id, v, d); }
  @Post("inspection-lots/:id/complete") @RequireQmsRole("qms:inspector") completeLot(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: CompleteLotDto) { return this.quality.completeLot(this.actor(r), id, v, d); }

  @Get("nonconformances") listNcrs(@Req() r: AuthenticatedRequest, @Query("status") s?: string) { return this.quality.listNcrs(this.actor(r), s); }
  @Post("nonconformances") @RequireQmsRole("qms:engineer") createNcr(@Req() r: AuthenticatedRequest, @Body() d: CreateNcrDto) { return this.quality.createNcr(this.actor(r), d); }
  @Get("nonconformances/:id") getNcr(@Req() r: AuthenticatedRequest, @Param("id") id: string) { return this.quality.getNcr(this.actor(r), id); }
  @Post("nonconformances/:id/contain") @RequireQmsRole("qms:engineer") contain(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: ContainmentDto) { return this.quality.contain(this.actor(r), id, v, d); }
  @Post("nonconformances/:id/analysis") @RequireQmsRole("qms:engineer") analyze(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: AnalysisDto) { return this.quality.analyze(this.actor(r), id, v, d); }
  @Post("nonconformances/:id/disposition") @RequireQmsRole("qms:approver") dispose(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: DispositionDto) { return this.quality.dispose(this.actor(r), id, v, d); }
  @Post("nonconformances/:id/close") @RequireQmsRole("qms:approver") closeNcr(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: CloseDto) { return this.quality.closeNcr(this.actor(r), id, v, d.closureReason); }

  @Get("capas") listCapas(@Req() r: AuthenticatedRequest, @Query("status") s?: string) { return this.quality.listCapas(this.actor(r), s); }
  @Post("capas") @RequireQmsRole("qms:engineer") createCapa(@Req() r: AuthenticatedRequest, @Body() d: CreateCapaDto) { return this.quality.createCapa(this.actor(r), d); }
  @Get("capas/:id") getCapa(@Req() r: AuthenticatedRequest, @Param("id") id: string) { return this.quality.getCapa(this.actor(r), id); }
  @Patch("capas/:id") @RequireQmsRole("qms:engineer") updateCapa(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: UpdateCapaDto) { return this.quality.updateCapa(this.actor(r), id, v, d); }
  @Post("capas/:id/submit") @RequireQmsRole("qms:engineer") submitCapa(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() _d: CommentDto) { return this.quality.transitionCapa(this.actor(r), id, v, "DRAFT", "IN_REVIEW"); }
  @Post("capas/:id/approve") @RequireQmsRole("qms:approver") approveCapa(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() _d: CommentDto) { return this.quality.transitionCapa(this.actor(r), id, v, "IN_REVIEW", "APPROVED"); }
  @Post("capas/:id/actions") @RequireQmsRole("qms:engineer") addAction(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: CreateActionDto) { return this.quality.addAction(this.actor(r), id, v, d); }
  @Post("capas/:id/start") @RequireQmsRole("qms:engineer") startCapa(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() _d: CommentDto) { return this.quality.transitionCapa(this.actor(r), id, v, "APPROVED", "IN_PROGRESS"); }
  @Post("capas/:id/actions/:actionId/complete") @RequireQmsRole("qms:engineer") completeAction(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Param("actionId") actionId: string, @Body() d: CompleteActionDto) { return this.quality.completeAction(this.actor(r), id, actionId, d); }
  @Post("capas/:id/effectiveness-review") @RequireQmsRole("qms:effectiveness-reviewer") effectiveness(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: EffectivenessDto) { return this.quality.effectiveness(this.actor(r), id, v, d); }
  @Post("capas/:id/close") @RequireQmsRole("qms:effectiveness-reviewer") closeCapa(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() _d: CloseDto) { return this.quality.closeCapa(this.actor(r), id, v); }
  @Get("quality-cases/:id/traceability") trace(@Req() r: AuthenticatedRequest, @Param("id") id: string) { return this.quality.traceability(this.actor(r), id); }
}
