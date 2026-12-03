// P1 부적합 입력 고도화 9개 Operation(불량 카탈로그·일괄 NCR·첨부·Pareto·추세)을 Defect 서비스에 연결한다.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { loadAppConfig } from "../config/app-config";
import { contentDisposition } from "../document/document.policy";
import { AnalyticsQueryDto, AttachmentDto, BulkNcrDto, CatalogQueryDto, CreateCatalogItemDto, UpdateCatalogItemDto } from "./defect.dto";
import { DefectService, type UploadedFile as UploadedAttachment } from "./defect.service";

const uuid = new ParseUUIDPipe();
const ATTACHMENT_READERS = ["qms:engineer", "qms:inspector", "qms:reviewer", "qms:approver"] as const;

@Controller()
export class DefectController {
  constructor(private readonly defects: DefectService) {}

  @Get("defect-catalog") listCatalog(@Req() r: AuthenticatedRequest, @Query() q: CatalogQueryDto) { return this.defects.listCatalog(actorContext(r), q.kind, q.includeInactive === "true"); }
  @Post("defect-catalog") @RequireQmsRole("qms:engineer") createCatalog(@Req() r: AuthenticatedRequest, @Body() d: CreateCatalogItemDto) { return this.defects.createCatalogItem(actorContext(r), d); }
  @Patch("defect-catalog/:id") @RequireQmsRole("qms:engineer") updateCatalog(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateCatalogItemDto) { return this.defects.updateCatalogItem(actorContext(r), id, v, d); }

  @Post("nonconformances/bulk") @RequireQmsRole("qms:engineer") bulk(@Req() r: AuthenticatedRequest, @Body() d: BulkNcrDto) { return this.defects.bulkCreate(actorContext(r), d); }

  // 증적 파일은 업무 역할만 본다(보안 검토 M3). 조회 전용 qms:viewer는 NCR 본문까지만.
  @Get("nonconformances/:id/attachments") @RequireQmsRole(...ATTACHMENT_READERS) listAttachments(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.defects.listAttachments(actorContext(r), id); }
  // 현장 검사원도 사진 증적을 올린다. 크기 상한은 multer 413, 형식은 문서관리와 같은 정책 422.
  @Post("nonconformances/:id/attachments") @RequireQmsRole("qms:engineer", "qms:inspector") @UseInterceptors(FileInterceptor("file", { limits: { fileSize: loadAppConfig().documentMaxBytes, files: 1 } }))
  attach(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: AttachmentDto, @UploadedFile() file?: UploadedAttachment) { return this.defects.attach(actorContext(r), id, file, d.note); }
  @Get("ncr-attachments/:id/file") @RequireQmsRole(...ATTACHMENT_READERS) async download(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Res() res: Response) {
    const file = await this.defects.download(actorContext(r), id);
    res.setHeader("content-type", file.mime);
    res.setHeader("content-disposition", contentDisposition(file.fileName));
    res.setHeader("x-content-sha256", file.sha256);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("content-security-policy", "default-src 'none'; sandbox");
    res.setHeader("cache-control", "no-store");
    res.end(file.buffer);
  }

  @Get("nonconformance-analytics/pareto") pareto(@Req() r: AuthenticatedRequest, @Query() q: AnalyticsQueryDto) { return this.defects.pareto(actorContext(r), q); }
  @Get("nonconformance-analytics/trend") trend(@Req() r: AuthenticatedRequest, @Query() q: AnalyticsQueryDto) { return this.defects.trend(actorContext(r), q); }
}
