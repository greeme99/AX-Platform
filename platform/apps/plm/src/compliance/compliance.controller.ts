// R1.2 RoHS/REACH 규제 준수·EBOM 롤업 및 R1.3 공용부품 탐색 API를 제공한다.
import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Req } from "@nestjs/common";
import { actorContext } from "../auth/actor-context";
import type { AuthenticatedRequest } from "../auth/plm-auth.guard";
import { RequireBusinessRole } from "../auth/require-business-role.decorator";
import { ComplianceService } from "./compliance.service";
import { UpsertComplianceDto } from "./dto/compliance.dto";

@Controller()
export class ComplianceController {
  constructor(private readonly compliance: ComplianceService) {}

  @Get("products/:id/compliance")
  get(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.compliance.get(id, actorContext(request));
  }

  @Put("products/:id/compliance")
  @RequireBusinessRole("plm:engineer")
  upsert(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: UpsertComplianceDto,
  ) {
    return this.compliance.upsert(id, dto, actorContext(request));
  }

  @Get("revisions/:id/compliance-rollup")
  rollup(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.compliance.rollupForRevision(id, actorContext(request));
  }

  @Get("products/:id/common-parts")
  commonParts(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.compliance.findCommonParts(id, actorContext(request));
  }
}
