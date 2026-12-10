// 고객 추가 정보 요청·회신(DEC-QMS-WEB-050-4). 사내(engineer)가 포털에서 보이는 불만에 질의를 남기고, 고객이 포털에서 한 번 답한다.
// 질의 행 자체가 OPEN → ANSWERED로 전이하며 SLA 시계는 멈추지 않는다(범위 밖). 종결된 불만에는 묻거나 답할 수 없다.
// ponytail: 질의 취소·재질의 수정은 없음(틀린 질의는 새 질의로 정정), 고객 답변에 첨부는 기존 불만 첨부 API를 쓴다.
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { AnswerInquiryDto, CreateInquiryDto } from "./customer.dto";
import type { CustomerWho } from "./customer-portal.service";

export const MAX_INQUIRIES_PER_COMPLAINT = 20;
export const MAX_OPEN_INQUIRIES = 5;
const PORTAL_FIELDS = { id: true, question: true, status: true, answer: true, askedAt: true, answeredAt: true } as const;
const VISIBLE = [{ channel: "PORTAL" }, { disclosedAt: { not: null } }];

@Injectable()
export class InquiryService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  // ── 사내 ──
  async listInternal(actor: ActorContext, complaintId: string) {
    if (!(await this.prisma.complaint.count({ where: { id: complaintId, companyCode: actor.companyCode } }))) throw new NotFoundException("Complaint not found");
    return this.prisma.complaintInquiry.findMany({ where: { complaintId, companyCode: actor.companyCode }, orderBy: { askedAt: "asc" } });
  }
  async ask(actor: ActorContext, complaintId: string, dto: CreateInquiryDto) {
    return this.prisma.$transaction(async (tx) => {
      // 불만 행을 잠가 개수 상한 확인과 종결·공개 상태 확인을 직렬화한다.
      const locked = await tx.complaint.updateMany({ where: { id: complaintId, companyCode: actor.companyCode, status: { not: "CLOSED" }, OR: VISIBLE }, data: { updatedAt: new Date() } });
      if (locked.count !== 1) {
        const row = await tx.complaint.findFirst({ where: { id: complaintId, companyCode: actor.companyCode }, select: { status: true } });
        if (!row) throw new NotFoundException("Complaint not found");
        if (row.status === "CLOSED") throw new ConflictException("Complaint is closed");
        throw new UnprocessableEntityException("The customer cannot see this complaint; disclose it before asking questions");
      }
      const all = await tx.complaintInquiry.findMany({ where: { complaintId, companyCode: actor.companyCode }, select: { status: true } });
      if (all.length >= MAX_INQUIRIES_PER_COMPLAINT) throw new UnprocessableEntityException(`A complaint can have at most ${MAX_INQUIRIES_PER_COMPLAINT} inquiries`);
      if (all.filter((i) => i.status === "OPEN").length >= MAX_OPEN_INQUIRIES) throw new UnprocessableEntityException(`At most ${MAX_OPEN_INQUIRIES} inquiries can await an answer`);
      const row = await tx.complaintInquiry.create({ data: { id: uuidv7(), companyCode: actor.companyCode, complaintId, question: dto.question, askedBy: actor.actorId, askedByName: actor.name } });
      await this.platform.audit(actor, "ASK", "Complaint", complaintId, dto.question.slice(0, 80), tx);
      return row;
    });
  }

  // ── 고객 포털 ──
  private async visible(who: CustomerWho, complaintId: string) {
    const row = await this.prisma.complaint.findFirst({ where: { id: complaintId, companyCode: who.companyCode, customerCode: who.customerCode, OR: VISIBLE }, select: { id: true, status: true } });
    if (!row) throw new NotFoundException("Complaint not found");
    return row;
  }
  async listFor(who: CustomerWho, complaintId: string) {
    await this.visible(who, complaintId);
    return this.prisma.complaintInquiry.findMany({ where: { complaintId, companyCode: who.companyCode }, select: PORTAL_FIELDS, orderBy: { askedAt: "asc" } });
  }
  async answer(who: CustomerWho, complaintId: string, inquiryId: string, dto: AnswerInquiryDto) {
    const c = await this.visible(who, complaintId);
    if (c.status === "CLOSED") throw new ConflictException("Complaint is closed");
    const actor: ActorContext = { actorId: who.actorId, companyCode: who.companyCode, roles: [], name: who.name };
    return this.prisma.$transaction(async (tx) => {
      // 한 번만 답한다: OPEN인 행만 갱신(동시 답변은 하나만 성공).
      const done = await tx.complaintInquiry.updateMany({ where: { id: inquiryId, complaintId, companyCode: who.companyCode, status: "OPEN" }, data: { status: "ANSWERED", answer: dto.answer, answeredBy: who.actorId, answeredByName: who.name, answeredAt: new Date() } });
      if (done.count !== 1) {
        if (!(await tx.complaintInquiry.count({ where: { id: inquiryId, complaintId, companyCode: who.companyCode } }))) throw new NotFoundException("Inquiry not found");
        throw new ConflictException("Inquiry is already answered");
      }
      await this.platform.audit(actor, "ANSWER", "Complaint", complaintId, inquiryId, tx);
      return tx.complaintInquiry.findFirstOrThrow({ where: { id: inquiryId }, select: PORTAL_FIELDS });
    });
  }
}
