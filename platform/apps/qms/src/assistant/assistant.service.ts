// AI-assistant 기록 질의응답(P9, DEC-QMS-WEB-035). 사용자 역할로 읽을 수 있는 기록 발췌만 공급자에 보내고, 인용은 전달한 기록만 인정한다. QMS 데이터는 변경하지 않는다(대화 기록만 추가).
import { BadGatewayException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import { type AssistantProvider, createProvider } from "./assistant.provider";
import { buildPrompt, extractKeywords, MAX_RECORDS, pickRecords, type RawRecord, toExcerpt, verifyCitations } from "./assistant.policy";

const NOTICE = "질문과 관련 기록 발췌가 외부 AI 공급자로 전송됩니다";
const NO_RECORDS = "질문과 관련된 기록을 찾지 못했습니다. 다른 키워드로 다시 질문해 주세요. (공급자 호출 없음)";
// 감사·지적·불만은 열람 역할만(각 컨트롤러 READERS와 동일). NCR·CAPA는 모든 QMS 역할, 조치는 열람 역할 외에는 본인 담당만.
const READERS = new Set(["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"]);
const json = (value: unknown) => value as Prisma.InputJsonValue;

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);
  private readonly provider: AssistantProvider | null = createProvider();
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  status() {
    return { enabled: !!this.provider, provider: this.provider?.name ?? null, model: this.provider?.model, notice: NOTICE };
  }

  // 키워드 ILIKE로 유형별 후보를 모은다(회사 격리 + 역할 제한).
  private async collect(actor: ActorContext, keywords: string[]): Promise<RawRecord[]> {
    const c = actor.companyCode;
    const reader = actor.roles.some((r) => READERS.has(r));
    const like = (...fields: string[]) => ({ OR: keywords.flatMap((k) => fields.map((f) => ({ [f]: { contains: k, mode: "insensitive" as const } }))) });
    const take = MAX_RECORDS;
    const [ncrs, capas, audits, findings, complaints, actions, capaActions] = await Promise.all([
      this.prisma.nonconformance.findMany({ where: { companyCode: c, ...like("description") }, orderBy: { createdAt: "desc" }, take }),
      this.prisma.capa.findMany({ where: { companyCode: c, ...like("title", "rootCause") }, orderBy: { createdAt: "desc" }, take }),
      reader ? this.prisma.internalAudit.findMany({ where: { companyCode: c, ...like("title", "area", "scope", "auditNo") }, orderBy: { plannedDate: "desc" }, take }) : [],
      reader ? this.prisma.auditFinding.findMany({ where: { companyCode: c, ...like("description", "clause", "findingNo") }, orderBy: { createdAt: "desc" }, take }) : [],
      reader ? this.prisma.complaint.findMany({ where: { companyCode: c, ...like("description", "complaintNo") }, orderBy: { createdAt: "desc" }, take }) : [],
      this.prisma.qualityAction.findMany({ where: { companyCode: c, ...(reader ? {} : { ownerId: actor.actorId }), ...like("title", "description") }, orderBy: { dueDate: "desc" }, take }),
      this.prisma.capaAction.findMany({ where: { capa: { companyCode: c }, ...(reader ? {} : { ownerId: actor.actorId }), ...like("description") }, orderBy: { dueDate: "desc" }, take }),
    ]);
    return pickRecords([
      ncrs.map((r) => ({ type: "NCR" as const, id: r.id, key: r.id, title: r.description.slice(0, 80), status: r.status, grade: r.severity, text: r.description })),
      capas.map((r) => ({ type: "CAPA" as const, id: r.id, key: r.id, title: r.title, status: r.status, text: r.rootCause })),
      audits.map((r) => ({ type: "AUDIT" as const, id: r.id, key: r.auditNo, title: r.title, status: r.status, text: `${r.area} / ${r.scope}` })),
      findings.map((r) => ({ type: "FINDING" as const, id: r.id, key: r.findingNo, title: `${r.findingNo} ${r.clause}`, status: r.status, grade: r.grade, text: r.description })),
      complaints.map((r) => ({ type: "COMPLAINT" as const, id: r.id, key: r.complaintNo, title: r.complaintNo, status: r.status, grade: r.severity, text: r.description })),
      [...actions.map((r) => ({ type: "ACTION" as const, id: r.id, key: r.id, title: r.title, status: r.status, text: r.description })), ...capaActions.map((r) => ({ type: "ACTION" as const, id: r.id, key: r.id, title: r.description.slice(0, 80), status: r.status, text: r.description }))],
    ]);
  }

  async ask(actor: ActorContext, question: string) {
    if (!this.provider) throw new ServiceUnavailableException("AI-assistant is disabled");
    const keywords = extractKeywords(question);
    const excerpts = keywords.length ? (await this.collect(actor, keywords)).map(toExcerpt) : [];
    const started = Date.now();
    let raw = NO_RECORDS;
    // 기록이 없으면 외부 전송 없이 안내 답변만 남긴다.
    if (excerpts.length) {
      try { raw = await this.provider.answer({ prompt: buildPrompt(question, excerpts), records: excerpts }); }
      catch (error) { this.logger.warn(`assistant provider failed: ${error instanceof Error ? error.message : "unknown"}`); throw new BadGatewayException("AI provider failed"); }
    }
    const latencyMs = excerpts.length ? Date.now() - started : 0;
    const { answer, citations, droppedCitations } = excerpts.length ? verifyCitations(raw, excerpts) : { answer: raw, citations: [], droppedCitations: [] };
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.assistantExchange.create({ data: { id: uuidv7(), companyCode: actor.companyCode, actorId: actor.actorId, question, answer, citations: json(citations), droppedCitations: json(droppedCitations), provider: this.provider!.name, model: this.provider!.model, latencyMs, recordCount: excerpts.length } });
      await this.platform.audit(actor, "CREATE", "AssistantExchange", row.id, question.slice(0, 200), tx);
      return { id: row.id, answer, citations, droppedCitations, provider: row.provider, model: row.model, latencyMs, recordCount: row.recordCount };
    });
  }

  list(actor: ActorContext) {
    return this.prisma.assistantExchange.findMany({ where: { companyCode: actor.companyCode, actorId: actor.actorId }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, question: true, provider: true, recordCount: true, createdAt: true } });
  }

  async get(actor: ActorContext, id: string) {
    const row = await this.prisma.assistantExchange.findFirst({ where: { id, companyCode: actor.companyCode, actorId: actor.actorId } });
    if (!row) throw new NotFoundException("Conversation not found");
    return row;
  }
}
