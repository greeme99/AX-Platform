// Engineering Change(ECR/ECO) API를 역할·직무분리·회사 경계로 제공한다.
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { actorContext } from "../auth/actor-context";
import type { AuthenticatedRequest } from "../auth/plm-auth.guard";
import { RequireBusinessRole } from "../auth/require-business-role.decorator";
import {
  ApproveChangeDto,
  CompleteChangeDto,
  CreateActionDto,
  CreateChangeDto,
  CreateImpactDto,
  ListChangesQuery,
  RejectChangeDto,
  UpdateActionDto,
} from "./dto/change.dto";
import { EngineeringChangesService } from "./engineering-changes.service";

@Controller("engineering-changes")
export class EngineeringChangesController {
  constructor(private readonly changes: EngineeringChangesService) {}

  @Get()
  list(@Req() request: AuthenticatedRequest, @Query() query: ListChangesQuery) {
    return this.changes.list(actorContext(request), query);
  }

  @Post()
  @RequireBusinessRole("plm:engineer")
  create(@Req() request: AuthenticatedRequest, @Body() dto: CreateChangeDto) {
    return this.changes.create(dto, actorContext(request));
  }

  @Get(":id")
  get(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.changes.get(id, actorContext(request));
  }

  @Post(":id/submit")
  @HttpCode(HttpStatus.OK)
  @RequireBusinessRole("plm:engineer")
  submit(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.changes.submit(id, actorContext(request));
  }

  @Post(":id/impacts")
  @RequireBusinessRole("plm:engineer", "plm:reviewer")
  addImpact(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: CreateImpactDto,
  ) {
    return this.changes.addImpact(id, dto, actorContext(request));
  }

  @Post(":id/actions")
  @RequireBusinessRole("plm:engineer")
  addAction(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: CreateActionDto,
  ) {
    return this.changes.addAction(id, dto, actorContext(request));
  }

  @Patch(":id/actions/:actionId")
  @RequireBusinessRole("plm:engineer")
  updateAction(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Param("actionId", new ParseUUIDPipe()) actionId: string,
    @Body() dto: UpdateActionDto,
  ) {
    return this.changes.updateAction(id, actionId, dto, actorContext(request));
  }

  @Post(":id/approve")
  @HttpCode(HttpStatus.OK)
  @RequireBusinessRole("plm:approver")
  approve(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: ApproveChangeDto,
  ) {
    return this.changes.approve(id, dto.comment, actorContext(request));
  }

  @Post(":id/reject")
  @HttpCode(HttpStatus.OK)
  @RequireBusinessRole("plm:approver")
  reject(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: RejectChangeDto,
  ) {
    return this.changes.reject(id, dto.reason, actorContext(request));
  }

  @Post(":id/convert-to-eco")
  @RequireBusinessRole("plm:engineer")
  convertToEco(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.changes.convertToEco(id, actorContext(request));
  }

  @Post(":id/start")
  @HttpCode(HttpStatus.OK)
  @RequireBusinessRole("plm:engineer")
  start(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.changes.start(id, actorContext(request));
  }

  @Post(":id/complete")
  @HttpCode(HttpStatus.OK)
  @RequireBusinessRole("plm:approver")
  complete(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: CompleteChangeDto,
  ) {
    return this.changes.complete(id, dto, actorContext(request));
  }
}
