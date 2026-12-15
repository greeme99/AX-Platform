// PFMEA 위험(DEC-QMS-WEB-054) Operation을 서비스에 연결한다. 열람은 READERS.
import { Controller, Get, Param, ParseUUIDPipe, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { RiskQueryDto } from "./pfmea-risk.dto";
import { PfmeaRiskService } from "./pfmea-risk.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller()
export class PfmeaRiskController {
  constructor(private readonly risks: PfmeaRiskService) {}

  @Get("pfmeas/:id/risk") @RequireQmsRole(...READERS) risk(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Query() q: RiskQueryDto) { return this.risks.risk(actorContext(r), id, q); }
}
