// P13 교육체계 Operation을 서비스에 연결한다. 과정 작성·이수 기록 qms:engineer, 열람은 READERS + inspector, 이수자 현황(matrix)은 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CreateTrainingCourseDto, CreateTrainingRecordDto, TrainingMatrixQueryDto, UpdateTrainingCourseDto } from "./training.dto";
import { TrainingService } from "./training.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller()
export class TrainingController {
  constructor(private readonly svc: TrainingService) {}

  @Get("training-courses") @RequireQmsRole(...READERS, "qms:inspector") list(@Req() r: AuthenticatedRequest) { return this.svc.list(actorContext(r)); }
  @Post("training-courses") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateTrainingCourseDto) { return this.svc.create(actorContext(r), d); }
  @Get("training-courses/:id") @RequireQmsRole(...READERS, "qms:inspector") get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.svc.getCourse(actorContext(r), id); }
  @Patch("training-courses/:id") @RequireQmsRole("qms:engineer") update(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateTrainingCourseDto) { return this.svc.update(actorContext(r), id, v, d); }
  @Get("training-courses/:id/records") @RequireQmsRole(...READERS, "qms:inspector") records(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.svc.listRecords(actorContext(r), id); }
  @Post("training-courses/:id/records") @RequireQmsRole("qms:engineer") addRecord(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: CreateTrainingRecordDto) { return this.svc.addRecord(actorContext(r), id, d); }
  @Get("training/me") @RequireQmsRole(...READERS, "qms:inspector") me(@Req() r: AuthenticatedRequest) { return this.svc.me(actorContext(r)); }
  @Get("training/matrix") @RequireQmsRole(...READERS) matrix(@Req() r: AuthenticatedRequest, @Query() q: TrainingMatrixQueryDto) { return this.svc.matrix(actorContext(r), q); }
}
