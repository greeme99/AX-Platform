// 고객 포털 Operation(DEC-QMS-WEB-050-2). 별도 realm 토큰만 받는다(@PortalOnly). 고객 코드는 토큰의 customer_code 클레임.
// 첨부는 올리기·목록만 되고 내려받기는 사내 역할 전용이다.
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { PortalOnly, portalCustomer } from "../auth/qms-auth";
import { loadAppConfig } from "../config/app-config";
import { AttachmentDto } from "../defect/defect.dto";
import { PORTAL_MAX_BYTES } from "../portal/portal.policy";
import { AnswerInquiryDto, ConfirmClosureDto, PortalComplaintDto } from "./customer.dto";
import { ClosureService } from "./closure.service";
import { InquiryService } from "./inquiry.service";
import { CustomerPortalService, type UploadedComplaintFile } from "./customer-portal.service";

const uuid = new ParseUUIDPipe();

@Controller("customer-portal")
@PortalOnly()
export class CustomerPortalController {
  constructor(private readonly portal: CustomerPortalService, private readonly inquiries: InquiryService, private readonly closure: ClosureService) {}
  @Get("customer") profile(@Req() r: AuthenticatedRequest) { return this.portal.profile(portalCustomer(r)); }
  @Get("complaints") list(@Req() r: AuthenticatedRequest) { return this.portal.list(portalCustomer(r)); }
  @Post("complaints") create(@Req() r: AuthenticatedRequest, @Body() d: PortalComplaintDto) { return this.portal.create(portalCustomer(r), d); }
  @Get("complaints/:id") get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.portal.get(portalCustomer(r), id); }
  @Get("complaints/:id/inquiries") inquiryList(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.inquiries.listFor(portalCustomer(r), id); }
  @Post("complaints/:id/inquiries/:inquiryId/answer") inquiryAnswer(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Param("inquiryId", uuid) inquiryId: string, @Body() d: AnswerInquiryDto) { return this.inquiries.answer(portalCustomer(r), id, inquiryId, d); }
  @Post("complaints/:id/confirmation") confirm(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: ConfirmClosureDto) { return this.closure.confirm(portalCustomer(r), id, d); }
  @Get("complaints/:id/attachments") files(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.portal.listFiles(portalCustomer(r), id); }
  // 크기 상한은 multer가 413(최대 10MB), 형식·시그니처·빈 파일은 정책이 422로 거부한다.
  @Post("complaints/:id/attachments") @UseInterceptors(FileInterceptor("file", { limits: { fileSize: Math.min(loadAppConfig().documentMaxBytes, PORTAL_MAX_BYTES), files: 1 } }))
  attach(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: AttachmentDto, @UploadedFile() file?: UploadedComplaintFile) { return this.portal.attach(portalCustomer(r), id, file, d.note); }
}
