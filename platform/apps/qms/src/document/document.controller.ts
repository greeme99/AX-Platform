// DEC-QMS-WEB-009 문서관리 11개 Operation을 Document 서비스에 연결한다.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { loadAppConfig } from "../config/app-config";
import { CreateDocumentDto, CreateDocumentVersionDto, DocumentListQueryDto, DocumentReviewDto, SignatureDto } from "./document.dto";
import { contentDisposition } from "./document.policy";
import { DocumentService, type UploadedFile as UploadedDocumentFile } from "./document.service";

const uuid = new ParseUUIDPipe();

@Controller()
export class DocumentController {
  constructor(private readonly documents: DocumentService) {}

  @Get("documents") list(@Req() r: AuthenticatedRequest, @Query() q: DocumentListQueryDto) { return this.documents.list(actorContext(r), q.category, q.q); }
  @Post("documents") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateDocumentDto) { return this.documents.create(actorContext(r), d); }
  @Get("documents/:id") get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.documents.get(actorContext(r), id); }
  @Post("documents/:id/versions") @RequireQmsRole("qms:engineer") createVersion(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: CreateDocumentVersionDto) { return this.documents.createVersion(actorContext(r), id, d); }

  // multer 메모리 저장. 크기 상한은 multer가 413으로, 형식·빈 파일은 정책이 422로 거부한다.
  @Put("document-versions/:id/file") @RequireQmsRole("qms:engineer") @UseInterceptors(FileInterceptor("file", { limits: { fileSize: loadAppConfig().documentMaxBytes, files: 1 } }))
  upload(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @UploadedFile() file?: UploadedDocumentFile) { return this.documents.upload(actorContext(r), id, v, file); }

  @Get("document-versions/:id/file") async download(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Res() res: Response) {
    const file = await this.documents.download(actorContext(r), id);
    res.setHeader("content-type", file.mime);
    res.setHeader("content-disposition", contentDisposition(file.fileName));
    res.setHeader("x-content-sha256", file.sha256);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("content-security-policy", "default-src 'none'; sandbox");
    res.setHeader("cache-control", "no-store");
    res.end(file.buffer);
  }

  @Post("document-versions/:id/submit") @RequireQmsRole("qms:engineer") submit(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: SignatureDto) { return this.documents.submit(actorContext(r), id, v, d.comment); }
  @Post("document-versions/:id/review") @RequireQmsRole("qms:reviewer") review(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: DocumentReviewDto) { return this.documents.review(actorContext(r), id, v, d.result === "APPROVED", d.comment); }
  @Post("document-versions/:id/approve") @RequireQmsRole("qms:approver") approve(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: SignatureDto) { return this.documents.approve(actorContext(r), id, v, d.comment); }
  @Post("document-versions/:id/release") @RequireQmsRole("qms:approver") release(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: SignatureDto) { return this.documents.release(actorContext(r), id, v, d.comment); }
  @Post("document-versions/:id/obsolete") @RequireQmsRole("qms:approver") obsolete(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: SignatureDto) { return this.documents.obsolete(actorContext(r), id, v, d.comment); }
}
