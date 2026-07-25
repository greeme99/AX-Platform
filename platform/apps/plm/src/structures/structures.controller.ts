// EBOM API를 Engineer·Reviewer·Approver 직무분리로 제공한다.
import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Req } from "@nestjs/common";
import { actorContext } from "../auth/actor-context";
import type { AuthenticatedRequest } from "../auth/plm-auth.guard";
import { RequireBusinessRole } from "../auth/require-business-role.decorator";
import { parseVersionHeader } from "../common/version-header";
import { CreateStructureDto, ReleaseStructureDto, ReviewStructureDto, UpdateStructureDto } from "./dto/structure.dto";
import { StructuresService } from "./structures.service";

@Controller()
export class StructuresController {
  constructor(private readonly structures: StructuresService) {}

  @Get("revisions/:id/structures")
  list(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.structures.list(id, actorContext(request));
  }

  @Post("revisions/:id/structures")
  @RequireBusinessRole("plm:engineer")
  create(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: CreateStructureDto,
  ) {
    return this.structures.create(id, dto, actorContext(request));
  }

  @Get("structures/:id")
  get(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.structures.get(id, actorContext(request));
  }

  @Patch("structures/:id")
  @RequireBusinessRole("plm:engineer")
  update(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Headers("if-match-version") rawVersion: string | undefined,
    @Body() dto: UpdateStructureDto,
  ) {
    return this.structures.update(id, parseVersionHeader(rawVersion), dto, actorContext(request));
  }

  @Post("structures/:id/submit")
  @HttpCode(HttpStatus.OK)
  @RequireBusinessRole("plm:engineer")
  submit(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.structures.submit(id, actorContext(request));
  }

  @Post("structures/:id/review")
  @HttpCode(HttpStatus.OK)
  @RequireBusinessRole("plm:reviewer")
  review(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: ReviewStructureDto,
  ) {
    return this.structures.review(id, dto.comment, actorContext(request));
  }

  @Post("structures/:id/release")
  @HttpCode(HttpStatus.OK)
  @RequireBusinessRole("plm:approver")
  release(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: ReleaseStructureDto,
  ) {
    return this.structures.release(id, dto.comment, actorContext(request));
  }

  @Get("products/:id/where-used")
  whereUsed(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.structures.whereUsed(id, actorContext(request));
  }
}
