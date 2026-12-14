// 협력사 마스터·ASL Operation(DEC-QMS-WEB-049). 등록·수정·상태 요청 qms:engineer, 상태 결정 qms:approver, 열람 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { contentDisposition } from "../document/document.policy";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { PpapQueryDto, PpapReviewDto, AnswerSqaDto, CertificateQueryDto, CreateCertificateDto, CreateNoticeDto, CreateSupplierDto, MessageQueryDto, RenewCertificateDto, StatusDecisionDto, StatusRequestDto, CreateSupplierAuditDto, SqaFindingDto, SqaScarDto, SupplierAuditQueryDto, SupplierQueryDto, UpdateSupplierDto } from "./supplier.dto";
import { CertificateService } from "./certificate.service";
import { SupplierMessageService } from "./message.service";
import { NoticeService } from "./notice.service";
import { SupplierService } from "./supplier.service";
import { SupplierAuditService } from "./sqa.service";
import { SupplierPpapService } from "./ppap-submission.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer", "qms:inspector"] as const;

@Controller()
export class SupplierController {
  constructor(private readonly suppliers: SupplierService, private readonly certs: CertificateService, private readonly notices: NoticeService, private readonly messages: SupplierMessageService, private readonly sqa: SupplierAuditService, private readonly ppap: SupplierPpapService) {}

  @Get("supplier-ppap") @RequireQmsRole(...READERS) ppapList(@Req() r: AuthenticatedRequest, @Query() q: PpapQueryDto) { return this.ppap.list(actorContext(r), q); }
  @Get("supplier-ppap/:id") @RequireQmsRole(...READERS) ppapGet(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.ppap.get(actorContext(r), id); }
  @Post("supplier-ppap/:id/review") @RequireQmsRole("qms:approver") ppapReview(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: PpapReviewDto) { return this.ppap.review(actorContext(r), id, v, d); }
  @Get("supplier-ppap-files/:id/file") @RequireQmsRole("qms:engineer", "qms:inspector", "qms:reviewer", "qms:approver") async ppapFile(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Res() res: Response) {
    const file = await this.ppap.download(actorContext(r), id);
    res.setHeader("content-type", file.mime);
    res.setHeader("content-disposition", contentDisposition(file.fileName));
    res.setHeader("x-content-sha256", file.sha256);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("content-security-policy", "default-src 'none'; sandbox");
    res.setHeader("cache-control", "no-store");
    res.end(file.buffer);
  }
  @Get("supplier-audits") @RequireQmsRole(...READERS) sqaList(@Req() r: AuthenticatedRequest, @Query() q: SupplierAuditQueryDto) { return this.sqa.list(actorContext(r), q); }
  @Post("supplier-audits") @RequireQmsRole("qms:engineer") sqaCreate(@Req() r: AuthenticatedRequest, @Body() d: CreateSupplierAuditDto) { return this.sqa.create(actorContext(r), d); }
  @Get("supplier-audits/:id") @RequireQmsRole(...READERS) sqaGet(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.sqa.get(actorContext(r), id); }
  @Post("supplier-audits/:id/start") @RequireQmsRole("qms:engineer") sqaStart(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.sqa.start(actorContext(r), id, v); }
  @Post("supplier-audits/:id/checklist/:code") @RequireQmsRole("qms:engineer") sqaAnswer(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Param("code") code: string, @Headers("if-match-version") v: string, @Body() d: AnswerSqaDto) { return this.sqa.answer(actorContext(r), id, code, v, d); }
  @Post("supplier-audits/:id/findings") @RequireQmsRole("qms:engineer") sqaFinding(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: SqaFindingDto) { return this.sqa.addFinding(actorContext(r), id, v, d); }
  @Post("supplier-audits/:id/findings/:no/scar") @RequireQmsRole("qms:engineer") sqaScar(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Param("no") no: string, @Headers("if-match-version") v: string, @Body() d: SqaScarDto) { return this.sqa.toScar(actorContext(r), id, no, v, d); }
  @Post("supplier-audits/:id/complete") @RequireQmsRole("qms:engineer") sqaComplete(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.sqa.complete(actorContext(r), id, v); }
  @Post("supplier-audits/:id/close") @RequireQmsRole("qms:approver") sqaClose(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.sqa.close(actorContext(r), id, v); }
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
