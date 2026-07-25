// Revision API를 Engineer·Reviewer·Approver 직무분리로 제공한다.
import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Req } from "@nestjs/common";
import { actorContext } from "../auth/actor-context";
import type { AuthenticatedRequest } from "../auth/plm-auth.guard";
import { RequireBusinessRole } from "../auth/require-business-role.decorator";
import { parseVersionHeader } from "../common/version-header";
import { ReleaseRevisionDto, ReviewRevisionDto, UpdateRevisionDto } from "./dto/revision.dto";
import { RevisionsService } from "./revisions.service";

@Controller("revisions")
export class RevisionsController {
  constructor(private readonly revisions: RevisionsService) {}

  @Get(":id")
  get(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.revisions.get(id, actorContext(request));
  }

  @Patch(":id")
  @RequireBusinessRole("plm:engineer")
  update(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Headers("if-match-version") rawVersion: string | undefined,
    @Body() dto: UpdateRevisionDto,
  ) {
    return this.revisions.update(id, parseVersionHeader(rawVersion), dto, actorContext(request));
  }

  @Post(":id/submit")
  @HttpCode(HttpStatus.OK)
  @RequireBusinessRole("plm:engineer")
  submit(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.revisions.submit(id, actorContext(request));
  }

  @Post(":id/review")
  @HttpCode(HttpStatus.OK)
  @RequireBusinessRole("plm:reviewer")
  review(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: ReviewRevisionDto,
  ) {
    return this.revisions.review(id, dto, actorContext(request));
  }

  @Post(":id/release")
  @HttpCode(HttpStatus.OK)
  @RequireBusinessRole("plm:approver")
  release(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: ReleaseRevisionDto,
  ) {
    return this.revisions.release(id, dto.comment, actorContext(request));
  }
}
