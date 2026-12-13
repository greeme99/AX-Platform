// 품질비용 Operation(DEC-QMS-WEB-045). 단가·기록·역분개·매출·구상 청구/회수 qms:engineer, 월 마감·구상 면제 qms:approver, 열람 READERS.
import { BadRequestException, Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Put, Query, Req, type PipeTransform } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { ChargebackQueryDto, CopqEntryQueryDto, CopqRangeQueryDto, CopqRateQueryDto, CopqSuggestionQueryDto, CreateChargebackDto, CreateCopqEntryDto, CreateCopqRateDto, ReasonDto, RecoverChargebackDto, RevenueDto } from "./copq.dto";
import { PERIOD } from "./copq.policy";
import { CopqService } from "./copq.service";

const uuid = new ParseUUIDPipe();
const period: PipeTransform<string, string> = { transform: (v) => { if (!PERIOD.test(v)) throw new BadRequestException("period must be YYYY-MM"); return v; } };
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer", "qms:inspector"] as const;

@Controller("copq")
export class CopqController {
  constructor(private readonly svc: CopqService) {}

  @Get("rates") @RequireQmsRole(...READERS) rates(@Req() r: AuthenticatedRequest, @Query() q: CopqRateQueryDto) { return this.svc.listRates(actorContext(r), q); }
  @Post("rates") @RequireQmsRole("qms:engineer") createRate(@Req() r: AuthenticatedRequest, @Body() d: CreateCopqRateDto) { return this.svc.createRate(actorContext(r), d); }
  @Get("entries") @RequireQmsRole(...READERS) entries(@Req() r: AuthenticatedRequest, @Query() q: CopqEntryQueryDto) { return this.svc.listEntries(actorContext(r), q); }
  @Post("entries") @RequireQmsRole("qms:engineer") createEntry(@Req() r: AuthenticatedRequest, @Body() d: CreateCopqEntryDto) { return this.svc.createEntry(actorContext(r), d); }
  @Post("entries/:id/reverse") @RequireQmsRole("qms:engineer") reverse(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: ReasonDto) { return this.svc.reverseEntry(actorContext(r), id, d); }
  @Get("suggestions") @RequireQmsRole(...READERS) suggestion(@Req() r: AuthenticatedRequest, @Query() q: CopqSuggestionQueryDto) { return this.svc.suggestion(actorContext(r), q); }
  @Get("periods") @RequireQmsRole(...READERS) periods(@Req() r: AuthenticatedRequest, @Query() q: CopqRangeQueryDto) { return this.svc.listPeriods(actorContext(r), q); }
  @Put("periods/:period/revenue") @RequireQmsRole("qms:engineer") revenue(@Req() r: AuthenticatedRequest, @Param("period", period) p: string, @Body() d: RevenueDto) { return this.svc.setRevenue(actorContext(r), p, d); }
  @Post("periods/:period/close") @RequireQmsRole("qms:approver") close(@Req() r: AuthenticatedRequest, @Param("period", period) p: string, @Headers("if-match-version") v?: string) { return this.svc.closePeriod(actorContext(r), p, v); }
  @Get("summary") @RequireQmsRole(...READERS) summary(@Req() r: AuthenticatedRequest, @Query() q: CopqRangeQueryDto) { return this.svc.summary(actorContext(r), q); }
  @Get("chargebacks") @RequireQmsRole(...READERS) chargebacks(@Req() r: AuthenticatedRequest, @Query() q: ChargebackQueryDto) { return this.svc.listChargebacks(actorContext(r), q); }
  @Post("chargebacks") @RequireQmsRole("qms:engineer") createChargeback(@Req() r: AuthenticatedRequest, @Body() d: CreateChargebackDto) { return this.svc.createChargeback(actorContext(r), d); }
  @Post("chargebacks/:id/recover") @RequireQmsRole("qms:engineer") recover(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: RecoverChargebackDto) { return this.svc.recover(actorContext(r), id, v, d); }
  @Post("chargebacks/:id/waive") @RequireQmsRole("qms:approver") waive(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: ReasonDto) { return this.svc.waive(actorContext(r), id, v, d); }
}
