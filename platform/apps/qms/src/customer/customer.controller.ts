// 고객 마스터 Operation(DEC-QMS-WEB-050-1). 등록·수정 qms:engineer, 열람 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { contentDisposition } from "../document/document.policy";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CreateCustomerDto, CreateInquiryDto, CustomerQueryDto, CustomerSummaryDto, UpdateCustomerDto } from "./customer.dto";
import { InquiryService } from "./inquiry.service";
import { SlaAlertService } from "./sla-alert.service";
import { CustomerPortalService } from "./customer-portal.service";
import { CustomerService } from "./customer.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer", "qms:inspector"] as const;

@Controller()
export class CustomerController {
  constructor(private readonly customers: CustomerService, private readonly portal: CustomerPortalService, private readonly inquiries: InquiryService, private readonly slaAlerts: SlaAlertService) {}
  @Get("customers") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: CustomerQueryDto) { return this.customers.list(actorContext(r), q); }
  @Get("customers/:id") @RequireQmsRole(...READERS) one(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.customers.getOne(actorContext(r), id); }
  @Post("customers") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateCustomerDto) { return this.customers.create(actorContext(r), d); }
  @Patch("customers/:id") @RequireQmsRole("qms:engineer") update(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateCustomerDto) { return this.customers.update(actorContext(r), id, v, d); }
  // 고객용 8D 요약 작성(engineer)·공개(approver, 작성자와 다른 사람). DEC-QMS-WEB-050-3.
  @Put("complaints/:id/customer-summary") @RequireQmsRole("qms:engineer") saveSummary(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: CustomerSummaryDto) { return this.portal.saveSummary(actorContext(r), id, v, d); }
  @Post("complaints/:id/disclose") @RequireQmsRole("qms:approver") disclose(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.portal.disclose(actorContext(r), id, v); }
  // SLA 알림 수신함(DEC-QMS-WEB-050-6): 열람 READERS, 읽음 처리·수동 스캔 engineer.
  @Get("complaint-sla-alerts") @RequireQmsRole(...READERS) slaList(@Req() r: AuthenticatedRequest) { return this.slaAlerts.list(actorContext(r)); }
  @Post("complaint-sla-alerts/scan") @RequireQmsRole("qms:engineer") slaScan(@Req() r: AuthenticatedRequest) { return this.slaAlerts.scanCompany(actorContext(r)); }
  @Post("complaint-sla-alerts/:id/read") @RequireQmsRole("qms:engineer") slaRead(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.slaAlerts.markRead(actorContext(r), id); }
  // 추가 정보 요청(DEC-QMS-WEB-050-4): 질의 작성 engineer, 열람 READERS. 답변은 고객 포털에서만.
  @Get("complaints/:id/inquiries") @RequireQmsRole(...READERS) inquiryList(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.inquiries.listInternal(actorContext(r), id); }
  @Post("complaints/:id/inquiries") @RequireQmsRole("qms:engineer") inquiryAsk(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: CreateInquiryDto) { return this.inquiries.ask(actorContext(r), id, d); }
  // 고객 증빙(DEC-QMS-WEB-050-2): 목록은 열람 역할, 내려받기는 engineer·inspector·reviewer·approver(viewer 제외).
  @Get("complaints/:id/attachments") @RequireQmsRole(...READERS) files(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.portal.listFilesInternal(actorContext(r), id); }
  @Get("complaint-attachments/:id/file") @RequireQmsRole("qms:engineer", "qms:inspector", "qms:reviewer", "qms:approver") async file(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Res() res: Response) {
    const file = await this.portal.download(actorContext(r), id);
    res.setHeader("content-type", file.mime);
    res.setHeader("content-disposition", contentDisposition(file.fileName));
    res.setHeader("x-content-sha256", file.sha256);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("content-security-policy", "default-src 'none'; sandbox");
    res.send(file.buffer);
  }
}
