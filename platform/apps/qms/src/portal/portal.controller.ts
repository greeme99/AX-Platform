// 협력사 포털 Operation(DEC-QMS-WEB-049-3·4). 별도 realm 토큰만 받는다(@PortalOnly). 협력사 코드는 토큰의 supplier_code 클레임.
// 증빙 파일은 올리기·목록만 되고 내려받기는 사내 역할 전용이다.
import { Body, Controller, Delete, Get, Headers, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, Req, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { PortalOnly, portalSupplier } from "../auth/qms-auth";
import { ScarResponseDto } from "../complaint/complaint.dto";
import type { UploadedScarFile } from "../complaint/scar-evidence.service";
import { loadAppConfig } from "../config/app-config";
import { AttachmentDto } from "../defect/defect.dto";
import { PpapCreateDto, PpapElementDto } from "../supplier/supplier.dto";
import { PORTAL_MAX_BYTES } from "./portal.policy";
import { PortalService } from "./portal.service";

const uuid = new ParseUUIDPipe();
const element = new ParseIntPipe();

@Controller("portal")
@PortalOnly()
export class PortalController {
  constructor(private readonly portal: PortalService) {}

  @Get("supplier") profile(@Req() r: AuthenticatedRequest) { return this.portal.profile(portalSupplier(r)); }
  @Get("certificates") certificates(@Req() r: AuthenticatedRequest) { return this.portal.certificates(portalSupplier(r)); }
  @Get("scorecard") scorecard(@Req() r: AuthenticatedRequest) { return this.portal.scorecard(portalSupplier(r)); }
  @Get("messages") messages(@Req() r: AuthenticatedRequest) { return this.portal.inbox(portalSupplier(r)); }
  @Post("messages/read-all") readAll(@Req() r: AuthenticatedRequest) { return this.portal.readAllMessages(portalSupplier(r)); }
  @Post("messages/:id/read") read(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.portal.readMessage(portalSupplier(r), id); }
  @Get("notices") notices(@Req() r: AuthenticatedRequest) { return this.portal.activeNotices(portalSupplier(r)); }
  @Get("ppap") ppapList(@Req() r: AuthenticatedRequest) { return this.portal.ppapList(portalSupplier(r)); }
  @Post("ppap") ppapCreate(@Req() r: AuthenticatedRequest, @Body() d: PpapCreateDto) { return this.portal.ppapCreate(portalSupplier(r), d); }
  @Get("ppap/:id") ppapGet(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.portal.ppapGet(portalSupplier(r), id); }
  @Put("ppap/:id/elements/:no") ppapElement(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Param("no", element) no: number, @Headers("if-match-version") v: string, @Body() d: PpapElementDto) { return this.portal.ppapElement(portalSupplier(r), id, no, v, d); }
  @Post("ppap/:id/elements/:no/files") @UseInterceptors(FileInterceptor("file", { limits: { fileSize: Math.min(loadAppConfig().documentMaxBytes, PORTAL_MAX_BYTES), files: 1 } }))
  ppapAttach(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Param("no", element) no: number, @Body() d: AttachmentDto, @UploadedFile() file?: UploadedScarFile) { return this.portal.ppapAttach(portalSupplier(r), id, no, file, d.note); }
  @Delete("ppap/:id/files/:fileId") ppapRemoveFile(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Param("fileId", uuid) fileId: string) { return this.portal.ppapRemoveFile(portalSupplier(r), id, fileId); }
  @Post("ppap/:id/submit") ppapSubmit(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string) { return this.portal.ppapSubmit(portalSupplier(r), id, v); }
  @Get("scars") scars(@Req() r: AuthenticatedRequest) { return this.portal.scars(portalSupplier(r)); }
  @Get("scars/:id") scar(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.portal.scar(portalSupplier(r), id); }
  @Post("scars/:id/response") respond(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: ScarResponseDto) { return this.portal.respond(portalSupplier(r), id, v, d); }
  @Get("scars/:id/attachments") attachments(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.portal.attachments(portalSupplier(r), id); }
  // 크기 상한은 multer가 413(최대 10MB), 형식·시그니처·빈 파일은 정책이 422로 거부한다.
  @Post("scars/:id/attachments") @UseInterceptors(FileInterceptor("file", { limits: { fileSize: Math.min(loadAppConfig().documentMaxBytes, PORTAL_MAX_BYTES), files: 1 } }))
  attach(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: AttachmentDto, @UploadedFile() file?: UploadedScarFile) { return this.portal.attach(portalSupplier(r), id, file, d.note); }
}
