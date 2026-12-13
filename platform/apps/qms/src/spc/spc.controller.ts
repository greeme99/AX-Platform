// P2 실시간 SPC 5개 Operation(SPC 특성 목록·계량형/계수형 관리도·신호 목록·신호 확인)을 SPC 서비스에 연결한다.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { AcknowledgeSignalDto, AttributeChartQueryDto, SignalQueryDto, VariableChartQueryDto } from "./spc.dto";
import { SpcService } from "./spc.service";

@Controller()
export class SpcController {
  constructor(private readonly spc: SpcService) {}

  @Get("spc/characteristics") characteristics(@Req() r: AuthenticatedRequest) { return this.spc.listCharacteristics(actorContext(r)); }
  @Get("spc/variable-chart") variable(@Req() r: AuthenticatedRequest, @Query() q: VariableChartQueryDto) { return this.spc.variableChart(actorContext(r), q.specificationCode, q.characteristicCode); }
  @Get("spc/attribute-chart") attribute(@Req() r: AuthenticatedRequest, @Query() q: AttributeChartQueryDto) { return this.spc.attributeChart(actorContext(r), q); }
  @Get("spc-signals") signals(@Req() r: AuthenticatedRequest, @Query() q: SignalQueryDto) { return this.spc.listSignals(actorContext(r), q); }
  @Post("spc-signals/:id/acknowledge") @RequireQmsRole("qms:engineer") acknowledge(@Req() r: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string, @Headers("if-match-version") v: string, @Body() d: AcknowledgeSignalDto) { return this.spc.acknowledge(actorContext(r), id, v, d.note); }
}
