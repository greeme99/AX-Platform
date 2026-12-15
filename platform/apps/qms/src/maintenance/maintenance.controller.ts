// 설비 보전(DEC-QMS-WEB-053) Operation을 서비스에 연결한다. 변경은 qms:engineer, 열람은 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { AssetQueryDto, AssetStatusDto, CreateAssetDto, UpdateAssetDto } from "./maintenance.dto";
import { MaintenanceService } from "./maintenance.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller()
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @Get("maintenance-assets") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: AssetQueryDto) { return this.maintenance.list(actorContext(r), q); }
  @Post("maintenance-assets") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateAssetDto) { return this.maintenance.create(actorContext(r), d); }
  @Get("maintenance-assets/:id") @RequireQmsRole(...READERS) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.maintenance.detail(actorContext(r), id); }
  @Patch("maintenance-assets/:id") @RequireQmsRole("qms:engineer") update(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateAssetDto) { return this.maintenance.update(actorContext(r), id, v, d); }
  @Post("maintenance-assets/:id/status") @RequireQmsRole("qms:engineer") status(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: AssetStatusDto) { return this.maintenance.changeStatus(actorContext(r), id, v, d); }
}
