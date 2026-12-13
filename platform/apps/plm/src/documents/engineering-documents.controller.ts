// Engineering Document 메타데이터 및 리비전 특별특성(CC/SC/KPC) API를 제공한다.
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import { actorContext } from "../auth/actor-context";
import type { AuthenticatedRequest } from "../auth/plm-auth.guard";
import { RequireBusinessRole } from "../auth/require-business-role.decorator";
import {
  CreateCharacteristicDto,
  CreateDocumentDto,
  ListDocumentsQuery,
  ReleaseDocumentDto,
} from "./dto/document.dto";
import { EngineeringDocumentsService } from "./engineering-documents.service";

@Controller()
export class EngineeringDocumentsController {
  constructor(private readonly documents: EngineeringDocumentsService) {}

  @Get("engineering-documents")
  list(@Req() request: AuthenticatedRequest, @Query() query: ListDocumentsQuery) {
    return this.documents.list(actorContext(request), query);
  }

  @Post("engineering-documents")
  @RequireBusinessRole("plm:engineer")
  create(@Req() request: AuthenticatedRequest, @Body() dto: CreateDocumentDto) {
    return this.documents.create(dto, actorContext(request));
  }

  @Get("engineering-documents/:id")
  get(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.documents.get(id, actorContext(request));
  }

  @Post("engineering-documents/:id/release")
  @HttpCode(HttpStatus.OK)
  @RequireBusinessRole("plm:approver")
  release(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: ReleaseDocumentDto,
  ) {
    return this.documents.release(id, dto.comment, actorContext(request));
  }

  @Get("revisions/:id/characteristics")
  listCharacteristics(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.documents.listCharacteristics(id, actorContext(request));
  }

  @Post("revisions/:id/characteristics")
  @RequireBusinessRole("plm:engineer")
  addCharacteristic(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: CreateCharacteristicDto,
  ) {
    return this.documents.addCharacteristic(id, dto, actorContext(request));
  }
}
