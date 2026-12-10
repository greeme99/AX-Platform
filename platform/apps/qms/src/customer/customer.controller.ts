// 고객 마스터 Operation(DEC-QMS-WEB-050-1). 등록·수정 qms:engineer, 열람 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CreateCustomerDto, CustomerQueryDto, UpdateCustomerDto } from "./customer.dto";
import { CustomerService } from "./customer.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer", "qms:inspector"] as const;

@Controller()
export class CustomerController {
  constructor(private readonly customers: CustomerService) {}
  @Get("customers") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: CustomerQueryDto) { return this.customers.list(actorContext(r), q); }
  @Get("customers/:id") @RequireQmsRole(...READERS) one(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.customers.getOne(actorContext(r), id); }
  @Post("customers") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateCustomerDto) { return this.customers.create(actorContext(r), d); }
  @Patch("customers/:id") @RequireQmsRole("qms:engineer") update(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateCustomerDto) { return this.customers.update(actorContext(r), id, v, d); }
}
