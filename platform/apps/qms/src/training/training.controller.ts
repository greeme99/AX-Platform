// P13 교육체계 Operation을 서비스에 연결한다. 과정 작성·이수 기록 qms:engineer, 열람은 READERS + inspector, 이수자 현황(matrix)은 READERS.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { CreateTrainingCourseDto, CreateTrainingRecordDto, CreateTrainingSessionDto, EnrollTraineesDto, PutTrainingExamDto, RecordAttendanceDto, SubmitExamDto, TrainingAlertQueryDto, TrainingMatrixQueryDto, UpdateTrainingCourseDto } from "./training.dto";
import { TrainingAlertService } from "./training-alert.service";
import { TrainingExamService } from "./training-exam.service";
import { TrainingSessionService } from "./training-session.service";
import { TrainingService } from "./training.service";

const uuid = new ParseUUIDPipe();
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;

@Controller()
export class TrainingController {
  constructor(private readonly svc: TrainingService, private readonly sessions: TrainingSessionService, private readonly exams: TrainingExamService, private readonly alerts: TrainingAlertService) {}

  @Get("training-courses") @RequireQmsRole(...READERS, "qms:inspector") list(@Req() r: AuthenticatedRequest) { return this.svc.list(actorContext(r)); }
  @Post("training-courses") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateTrainingCourseDto) { return this.svc.create(actorContext(r), d); }
  @Get("training-courses/:id") @RequireQmsRole(...READERS, "qms:inspector") get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.svc.getCourse(actorContext(r), id); }
  @Patch("training-courses/:id") @RequireQmsRole("qms:engineer") update(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: UpdateTrainingCourseDto) { return this.svc.update(actorContext(r), id, v, d); }
  @Get("training-courses/:id/records") @RequireQmsRole(...READERS, "qms:inspector") records(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.svc.listRecords(actorContext(r), id); }
  @Post("training-courses/:id/records") @RequireQmsRole("qms:engineer") addRecord(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: CreateTrainingRecordDto) { return this.svc.addRecord(actorContext(r), id, d); }
  @Get("training/me") @RequireQmsRole(...READERS, "qms:inspector") me(@Req() r: AuthenticatedRequest) { return this.svc.me(actorContext(r)); }
  // 교육 회차(DEC-QMS-WEB-051-1): 작성·배정·출석·취소 qms:engineer, 회차 목록·내 회차 열람, 배정 명단은 READERS.
  @Get("training-courses/:id/sessions") @RequireQmsRole(...READERS, "qms:inspector") sessionList(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.sessions.list(actorContext(r), id); }
  @Post("training-courses/:id/sessions") @RequireQmsRole("qms:engineer") sessionCreate(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: CreateTrainingSessionDto) { return this.sessions.create(actorContext(r), id, d); }
  @Get("training/my-sessions") @RequireQmsRole(...READERS, "qms:inspector") mySessions(@Req() r: AuthenticatedRequest) { return this.sessions.mine(actorContext(r)); }
  @Get("training-sessions/:id/enrollments") @RequireQmsRole(...READERS) enrollments(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.sessions.listEnrollments(actorContext(r), id); }
  @Post("training-sessions/:id/enrollments") @RequireQmsRole("qms:engineer") enroll(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: EnrollTraineesDto) { return this.sessions.enroll(actorContext(r), id, d); }
  @Post("training-sessions/:id/attendance") @RequireQmsRole("qms:engineer") attendance(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: RecordAttendanceDto) { return this.sessions.attendance(actorContext(r), id, d); }
  @Post("training-sessions/:id/cancel") @RequireQmsRole("qms:engineer") cancelSession(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.sessions.cancel(actorContext(r), id); }
  // 시험(DEC-QMS-WEB-051-2): 정의 작성 qms:engineer, 정답 포함 조회는 engineer/reviewer/approver, 응시 화면·제출은 READERS + inspector(본인).
  @Put("training-courses/:id/exam") @RequireQmsRole("qms:engineer") examPut(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: PutTrainingExamDto) { return this.exams.put(actorContext(r), id, d); }
  @Get("training-courses/:id/exam") @RequireQmsRole("qms:engineer", "qms:reviewer", "qms:approver") examGet(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.exams.get(actorContext(r), id); }
  @Get("training-courses/:id/exam/take") @RequireQmsRole(...READERS, "qms:inspector") examTake(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.exams.take(actorContext(r), id); }
  @Post("training-courses/:id/exam/attempts") @RequireQmsRole(...READERS, "qms:inspector") examSubmit(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Body() d: SubmitExamDto) { return this.exams.submit(actorContext(r), id, d); }
  // 만료·미이수 알림(DEC-QMS-WEB-051-4): 내 알림 열람·읽음은 열람 역할+inspector, 전체(all=true)는 관리 역할, 수동 스캔 qms:engineer.
  @Get("training-alerts") @RequireQmsRole(...READERS, "qms:inspector") alertList(@Req() r: AuthenticatedRequest, @Query() q: TrainingAlertQueryDto) { return this.alerts.list(actorContext(r), q.all === "true"); }
  @Post("training-alerts/scan") @RequireQmsRole("qms:engineer") alertScan(@Req() r: AuthenticatedRequest) { return this.alerts.scanCompany(actorContext(r)); }
  @Post("training-alerts/:id/read") @RequireQmsRole(...READERS, "qms:inspector") alertRead(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.alerts.markRead(actorContext(r), id); }
  @Get("training/matrix") @RequireQmsRole(...READERS) matrix(@Req() r: AuthenticatedRequest, @Query() q: TrainingMatrixQueryDto) { return this.svc.matrix(actorContext(r), q); }
}
