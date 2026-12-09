// P6 고객 불만·8D·SCAR·협력사 평가표 11개 Operation을 Complaint 서비스에 연결한다. 등록·단계·묶기·발행·응답 입력은 qms:engineer, SCAR 검토는 qms:reviewer.
import { Body, Controller, Get, Headers, Param, ParseEnumPipe, ParseUUIDPipe, Post, Query, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { contentDisposition } from "../document/document.policy";
import { ScarEvidenceService } from "./scar-evidence.service";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { ComplaintQueryDto, CompleteStageDto, CreateComplaintDto, CreateScarDto, GroupComplaintsDto, ScarQueryDto, ScarResponseDto, ScarReviewDto, ScorecardQueryDto, STAGE_PARAM } from "./complaint.dto";
import type { EightDStage } from "./complaint.policy";
import { ComplaintService } from "./complaint.service";

const uuid = new ParseUUIDPipe();
// 고객·협력사 정보 열람은 품질 사무 역할과 조회자만(현장 검사원 제외, DEC-QMS-WEB-031).
const READERS = ["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"] as const;
// 증빙 파일은 업무 역할만 본다(조회 전용 viewer 제외, NCR 증적과 같은 기준).
const EVIDENCE_READERS = ["qms:engineer", "qms:inspector", "qms:reviewer", "qms:approver"] as const;
const stagePipe = new ParseEnumPipe(Object.fromEntries(STAGE_PARAM.map((s) => [s, s])));

@Controller()
export class ComplaintController {
  constructor(private readonly complaints: ComplaintService, private readonly evidence: ScarEvidenceService) {}

  @Get("complaints") @RequireQmsRole(...READERS) list(@Req() r: AuthenticatedRequest, @Query() q: ComplaintQueryDto) { return this.complaints.listComplaints(actorContext(r), q); }
  @Post("complaints") @RequireQmsRole("qms:engineer") create(@Req() r: AuthenticatedRequest, @Body() d: CreateComplaintDto) { return this.complaints.createComplaint(actorContext(r), d); }
  @Get("complaints/:id") @RequireQmsRole(...READERS) get(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.complaints.getComplaint(actorContext(r), id); }
  @Post("complaints/:id/stages/:stage") @RequireQmsRole("qms:engineer") stage(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Param("stage", stagePipe) stage: EightDStage, @Headers("if-match-version") v: string, @Body() d: CompleteStageDto) { return this.complaints.completeStage(actorContext(r), id, stage, v, d.summary); }
  @Post("complaints/:id/group") @RequireQmsRole("qms:engineer") group(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: GroupComplaintsDto) { return this.complaints.groupComplaints(actorContext(r), id, v, d); }

  @Get("scars") @RequireQmsRole(...READERS) scars(@Req() r: AuthenticatedRequest, @Query() q: ScarQueryDto) { return this.complaints.listScars(actorContext(r), q); }
  @Post("scars") @RequireQmsRole("qms:engineer") issue(@Req() r: AuthenticatedRequest, @Body() d: CreateScarDto) { return this.complaints.createScar(actorContext(r), d); }
  @Get("scars/:id") @RequireQmsRole(...READERS) scar(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.complaints.getScar(actorContext(r), id); }
  @Get("scars/:id/attachments") @RequireQmsRole(...EVIDENCE_READERS) scarAttachments(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string) { return this.evidence.listInternal(actorContext(r), id); }
  @Get("scar-attachments/:id/file") @RequireQmsRole(...EVIDENCE_READERS) async scarFile(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Res() res: Response) {
    const file = await this.evidence.download(actorContext(r), id);
    res.setHeader("content-type", file.mime);
    res.setHeader("content-disposition", contentDisposition(file.fileName));
    res.setHeader("x-content-sha256", file.sha256);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("content-security-policy", "default-src 'none'; sandbox");
    res.setHeader("cache-control", "no-store");
    res.end(file.buffer);
  }
  @Post("scars/:id/response") @RequireQmsRole("qms:engineer") respond(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: ScarResponseDto) { return this.complaints.respondScar(actorContext(r), id, v, d); }
  @Post("scars/:id/review") @RequireQmsRole("qms:reviewer") review(@Req() r: AuthenticatedRequest, @Param("id", uuid) id: string, @Headers("if-match-version") v: string, @Body() d: ScarReviewDto) { return this.complaints.reviewScar(actorContext(r), id, v, d); }

  @Get("supplier-scorecard") @RequireQmsRole(...READERS) scorecard(@Req() r: AuthenticatedRequest, @Query() q: ScorecardQueryDto) { return this.complaints.scorecard(actorContext(r), q); }
}
