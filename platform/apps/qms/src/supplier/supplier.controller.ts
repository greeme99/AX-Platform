// 협력사 마스터·ASL Operation(DEC-QMS-WEB-049). 등록·수정·상태 요청 qms:engineer, 상태 결정 qms:approver, 열람 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CreateSupplierDto, StatusDecisionDto, StatusRequestDto, SupplierQueryDto, UpdateSupplierDto } from "./supplier.dto";
import { SupplierService } from "./supplier.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer", "qms:inspector"] as const;

@Controller()
export class SupplierController {
  constructor(private readonly suppliers: SupplierService) {}

  @Get("suppliers") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: SupplierQueryDto) { return this.suppliers.list(actorContext(r), q); }
  @Post("suppliers") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateSupplierDto) { return this.suppliers.create(actorContext(r), d); }
  @Get("suppliers/unregistered-codes") @RequireQmsRole("qms:engineer", "qms:reviewer", "qms:approver", "qms:viewer") unregistered(@Req() r: AuthenticatedRequest) { return this.suppliers.unregisteredCodes(actorContext(r)); }
  @Get("suppliers/:id") @RequireQmsRole(...READERS) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.suppliers.getOne(actorContext(r), id); }
  @Patch("suppliers/:id") @RequireQmsRole("qms:engineer") update(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateSupplierDto) { return this.suppliers.update(actorContext(r), id, v, d); }
  @Post("suppliers/:id/status-requests") @RequireQmsRole("qms:engineer") request(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: StatusRequestDto) { return this.suppliers.requestStatus(actorContext(r), id, v, d); }
  @Post("suppliers/:id/status-requests/decision") @RequireQmsRole("qms:approver") decide(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: StatusDecisionDto) { return this.suppliers.decideStatus(actorContext(r), id, v, d); }
}
