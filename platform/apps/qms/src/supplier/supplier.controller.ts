// 협력사 마스터·ASL Operation(DEC-QMS-WEB-049). 등록·수정·상태 요청 qms:engineer, 상태 결정 qms:approver, 열람 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CertificateQueryDto, CreateCertificateDto, CreateNoticeDto, CreateSupplierDto, MessageQueryDto, RenewCertificateDto, StatusDecisionDto, StatusRequestDto, SupplierQueryDto, UpdateSupplierDto } from "./supplier.dto";
import { CertificateService } from "./certificate.service";
import { SupplierMessageService } from "./message.service";
import { NoticeService } from "./notice.service";
import { SupplierService } from "./supplier.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer", "qms:inspector"] as const;

@Controller()
export class SupplierController {
  constructor(private readonly suppliers: SupplierService, private readonly certs: CertificateService, private readonly notices: NoticeService, private readonly messages: SupplierMessageService) {}

  @Get("suppliers") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: SupplierQueryDto) { return this.suppliers.list(actorContext(r), q); }
  @Post("suppliers") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateSupplierDto) { return this.suppliers.create(actorContext(r), d); }
  @Get("suppliers/unregistered-codes") @RequireQmsRole("qms:engineer", "qms:reviewer", "qms:approver", "qms:viewer") unregistered(@Req() r: AuthenticatedRequest) { return this.suppliers.unregisteredCodes(actorContext(r)); }
  @Get("supplier-messages") @RequireQmsRole(...READERS) messageList(@Req() r: AuthenticatedRequest, @Query() q: MessageQueryDto) { return this.messages.listFor(actorContext(r), q.supplierCode); }
  @Get("supplier-notices") @RequireQmsRole(...READERS) noticeList(@Req() r: AuthenticatedRequest) { return this.notices.list(actorContext(r)); }
  @Post("supplier-notices") @RequireQmsRole("qms:engineer") noticeCreate(@Req() r: AuthenticatedRequest, @Body() d: CreateNoticeDto) { return this.notices.create(actorContext(r), d); }
  @Post("supplier-notices/:id/withdraw") @RequireQmsRole("qms:engineer") noticeWithdraw(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.notices.withdraw(actorContext(r), id); }
  @Get("supplier-certificates") @RequireQmsRole(...READERS) certList(@Req() r: AuthenticatedRequest, @Query() q: CertificateQueryDto) { return this.certs.listAll(actorContext(r), q); }
  @Patch("supplier-certificates/:id") @RequireQmsRole("qms:engineer") certRenew(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: RenewCertificateDto) { return this.certs.renew(actorContext(r), id, v, d); }
  @Get("suppliers/:id/certificates") @RequireQmsRole(...READERS) certsOf(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.certs.listFor(actorContext(r), id); }
  @Post("suppliers/:id/certificates") @RequireQmsRole("qms:engineer") certCreate(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: CreateCertificateDto) { return this.certs.create(actorContext(r), id, d); }
  @Get("suppliers/:id") @RequireQmsRole(...READERS) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.suppliers.getOne(actorContext(r), id); }
  @Patch("suppliers/:id") @RequireQmsRole("qms:engineer") update(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateSupplierDto) { return this.suppliers.update(actorContext(r), id, v, d); }
  @Post("suppliers/:id/status-requests") @RequireQmsRole("qms:engineer") request(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: StatusRequestDto) { return this.suppliers.requestStatus(actorContext(r), id, v, d); }
  @Post("suppliers/:id/status-requests/decision") @RequireQmsRole("qms:approver") decide(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: StatusDecisionDto) { return this.suppliers.decideStatus(actorContext(r), id, v, d); }
}
