// P13 교육체계 API 엔드포인트를 노출한다.
import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CreateTrainingCourseDto, RecordTrainingCompletionDto, TriggerRetrainingDto } from "./training.dto";
import { TrainingService } from "./training.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:inspector", "qms:viewer"] as const;

@Controller()
export class TrainingController {
  constructor(private readonly training: TrainingService) {}

  @Get("training-courses") @RequireQmsRole(...READERS)
  listCourses(@Req() r: AuthenticatedRequest, @Query("targetRole") targetRole?: string) { return this.training.listCourses(actorContext(r), targetRole); }

  @Post("training-courses") @RequireQmsRole("qms:engineer", "qms:approver")
  createCourse(@Req() r: AuthenticatedRequest, @Body() dto: CreateTrainingCourseDto) { return this.training.createCourse(actorContext(r), dto); }

  @Post("training-courses/:id/records") @RequireQmsRole("qms:engineer", "qms:approver")
  recordCompletion(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() dto: RecordTrainingCompletionDto) { return this.training.recordCompletion(actorContext(r), id, dto); }

  @Post("training-courses/:id/retrain") @RequireQmsRole("qms:engineer", "qms:approver")
  triggerRetraining(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() dto: TriggerRetrainingDto) { return this.training.triggerRetraining(actorContext(r), id, dto); }

  @Get("training-qualifications/check") @RequireQmsRole(...READERS)
  checkQualification(@Req() r: AuthenticatedRequest, @Query("traineeId") traineeId?: string, @Query("workCenter") workCenter?: string, @Query("enforce") enforce?: string) {
    return this.training.checkQualification(actorContext(r), traineeId, workCenter, enforce === "true");
  }
}
