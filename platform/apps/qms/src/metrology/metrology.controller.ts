// P4 계측기·교정·MSA 8개 Operation을 Metrology 서비스에 연결한다. 마스터·교정·연구 등록은 qms:engineer.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CalibrationDto, CreateEquipmentDto, CreateMsaStudyDto, EquipmentQueryDto, MaintenanceDto, MsaQueryDto, UpdateEquipmentDto } from "./metrology.dto";
import { MetrologyService } from "./metrology.service";

const uuid = new ParseUUIDPipe();

@Controller()
export class MetrologyController {
  constructor(private readonly metrology: MetrologyService) {}

  @Get("equipment") list(@Req() r: AuthenticatedRequest, @Query() q: EquipmentQueryDto) { return this.metrology.listEquipment(actorContext(r), q); }
  @Post("equipment") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateEquipmentDto) { return this.metrology.createEquipment(actorContext(r), d); }
  @Get("equipment/:id") get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.metrology.getEquipment(actorContext(r), id); }
  @Patch("equipment/:id") @RequireQmsRole("qms:engineer") update(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateEquipmentDto) { return this.metrology.updateEquipment(actorContext(r), id, v, d); }
  @Post("equipment/:id/calibrations") @RequireQmsRole("qms:engineer") calibrate(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: CalibrationDto) { return this.metrology.recordCalibration(actorContext(r), id, d); }
  @Post("equipment/:id/maintenances") @RequireQmsRole("qms:engineer") maintain(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: MaintenanceDto) { return this.metrology.recordMaintenance(actorContext(r), id, d); }

  @Get("msa-studies") studies(@Req() r: AuthenticatedRequest, @Query() q: MsaQueryDto) { return this.metrology.listStudies(actorContext(r), q.equipmentId); }
  @Post("msa-studies") @RequireQmsRole("qms:engineer") createStudy(@Req() r: AuthenticatedRequest, @Body() d: CreateMsaStudyDto) { return this.metrology.createStudy(actorContext(r), d); }
  @Get("msa-studies/:id") study(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.metrology.getStudy(actorContext(r), id); }
}
