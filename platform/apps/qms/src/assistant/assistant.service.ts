// AI-assistant 기록 질의응답(P9, DEC-QMS-WEB-035)과 초안·해석(DEC-QMS-WEB-047). 사용자 역할로 읽을 수 있는 기록 발췌만 공급자에 보내고, 인용은 전달한 기록만 인정한다.
// QMS 데이터는 변경하지 않는다(대화 기록과 "사용" 표시만 추가). 초안은 사람이 복사해 화면에 붙여 넣는다.
import { BadGatewayException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService } from "../common/platform";
import { CopqService } from "../copq/copq.service";
import { PrismaService } from "../prisma/prisma";
import { SpcService } from "../spc/spc.service";
import { type AssistantProvider, createProvider } from "./assistant.provider";
import { buildDraftPrompt, buildInsightPrompt, buildPrompt, DRAFT_KINDS, DRAFT_SCOPE, type DraftKind, type Excerpt, extractKeywords, type InsightKind, MAX_RECORDS, parseCodeSuggestions, pickRecords, type RawRecord, type RecordType, toExcerpt, unverifiedNumbers, verifyCitations } from "./assistant.policy";
import type { InsightDto } from "./assistant.dto";

const NOTICE = "질문과 관련 기록 발췌가 외부 AI 공급자로 전송됩니다";
const NO_RECORDS = "질문과 관련된 기록을 찾지 못했습니다. 다른 키워드로 다시 질문해 주세요. (공급자 호출 없음)";
// 감사·지적·불만·품질계획·변경·COPQ는 열람 역할만(각 컨트롤러 READERS와 동일). NCR·CAPA는 모든 QMS 역할, 조치는 열람 역할 외에는 본인 담당만.
const READERS = new Set(["qms:engineer", "qms:reviewer", "qms:approver", "qms:effectiveness-reviewer", "qms:viewer"]);
const json = (value: unknown) => value as Prisma.InputJsonValue;
const str = (v: unknown) => (typeof v === "string" ? v : "");

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);
  private readonly provider: AssistantProvider | null = createProvider();
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly spc: SpcService, private readonly copq: CopqService) {}

  status() {
    return { enabled: !!this.provider, provider: this.provider?.name ?? null, model: this.provider?.model, notice: NOTICE };
  }

  private isReader(actor: ActorContext) { return actor.roles.some((r) => READERS.has(r)); }

  // 키워드 ILIKE로 유형별 후보를 모은다(회사 격리 + 역할 제한). scope가 있으면 그 유형만 조회한다. mask는 외부 전송 전 가릴 고객·협력사 코드.
  private async collect(actor: ActorContext, keywords: string[], scope?: readonly RecordType[]): Promise<RawRecord[]> {
    const c = actor.companyCode;
    const reader = this.isReader(actor);
    const on = (t: RecordType, readerOnly = false) => (!scope || scope.includes(t)) && (!readerOnly || reader);
    const like = (...fields: string[]) => ({ OR: keywords.flatMap((k) => fields.map((f) => ({ [f]: { contains: k, mode: "insensitive" as const } }))) });
    const take = MAX_RECORDS;
    const none = Promise.resolve([] as never[]);
    const [ncrs, capas, audits, findings, complaints, actions, capaActions, pfmeas, plans, fais, apqps, ppaps, changes, copqs] = await Promise.all([
      on("NCR") ? this.prisma.nonconformance.findMany({ where: { companyCode: c, ...like("description") }, orderBy: { createdAt: "desc" }, take }) : none,
      on("CAPA") ? this.prisma.capa.findMany({ where: { companyCode: c, ...like("title", "rootCause") }, orderBy: { createdAt: "desc" }, take }) : none,
      on("AUDIT", true) ? this.prisma.internalAudit.findMany({ where: { companyCode: c, ...like("title", "area", "scope", "auditNo") }, orderBy: { plannedDate: "desc" }, take }) : none,
      on("FINDING", true) ? this.prisma.auditFinding.findMany({ where: { companyCode: c, ...like("description", "clause", "findingNo") }, orderBy: { createdAt: "desc" }, take }) : none,
      on("COMPLAINT", true) ? this.prisma.complaint.findMany({ where: { companyCode: c, ...like("description", "complaintNo") }, orderBy: { createdAt: "desc" }, take }) : none,
      on("ACTION") ? this.prisma.qualityAction.findMany({ where: { companyCode: c, ...(reader ? {} : { ownerId: actor.actorId }), ...like("title", "description") }, orderBy: { dueDate: "desc" }, take }) : none,
      on("ACTION") ? this.prisma.capaAction.findMany({ where: { capa: { companyCode: c }, ...(reader ? {} : { ownerId: actor.actorId }), ...like("description") }, orderBy: { dueDate: "desc" }, take }) : none,
      on("PFMEA", true) ? this.prisma.pfmea.findMany({ where: { companyCode: c, ...like("title", "pfmeaNo") }, orderBy: { createdAt: "desc" }, take }) : none,
      on("CONTROL_PLAN", true) ? this.prisma.controlPlan.findMany({ where: { companyCode: c, ...like("planNo") }, orderBy: { createdAt: "desc" }, take }) : none,
      on("FAI", true) ? this.prisma.firstArticleInspection.findMany({ where: { companyCode: c, ...like("faiNo", "rejectReason") }, orderBy: { createdAt: "desc" }, take }) : none,
      on("APQP", true) ? this.prisma.apqpProject.findMany({ where: { companyCode: c, ...like("projectNo", "title") }, orderBy: { createdAt: "desc" }, take }) : none,
      on("PPAP", true) ? this.prisma.ppapSubmission.findMany({ where: { companyCode: c, ...like("ppapNo", "customerNote") }, orderBy: { createdAt: "desc" }, take }) : none,
      on("CHANGE", true) ? this.prisma.changeRequest.findMany({ where: { companyCode: c, ...like("changeNo", "title", "description") }, orderBy: { createdAt: "desc" }, take }) : none,
      on("COPQ", true) ? this.prisma.copqEntry.findMany({ where: { companyCode: c, ...like("memo", "element", "defectCode") }, orderBy: { createdAt: "desc" }, take }) : none,
    ]);
    // PFMEA 발췌는 공정·고장·영향·원인 문구만(S/O/D 점수는 보내지 않는다).
    const pfmeaText = (items: unknown) => (Array.isArray(items) ? items : []).slice(0, 10).map((i) => [i?.processStep, i?.failureMode, i?.effect, i?.cause].map(str).join(" | ")).join("; ");
    return pickRecords([
      ncrs.map((r) => ({ type: "NCR" as const, id: r.id, key: r.id, title: r.description.slice(0, 80), status: r.status, grade: r.severity, text: r.description })),
      capas.map((r) => ({ type: "CAPA" as const, id: r.id, key: r.id, title: r.title, status: r.status, text: r.rootCause })),
      audits.map((r) => ({ type: "AUDIT" as const, id: r.id, key: r.auditNo, title: r.title, status: r.status, text: `${r.area} / ${r.scope}` })),
      findings.map((r) => ({ type: "FINDING" as const, id: r.id, key: r.findingNo, title: `${r.findingNo} ${r.clause}`, status: r.status, grade: r.grade, text: r.description })),
      complaints.map((r) => ({ type: "COMPLAINT" as const, id: r.id, key: r.complaintNo, title: r.complaintNo, status: r.status, grade: r.severity, text: r.description, mask: [r.customerCode] })),
      [...actions.map((r) => ({ type: "ACTION" as const, id: r.id, key: r.id, title: r.title, status: r.status, text: r.description })), ...capaActions.map((r) => ({ type: "ACTION" as const, id: r.id, key: r.id, title: r.description.slice(0, 80), status: r.status, text: r.description }))],
      pfmeas.map((r) => ({ type: "PFMEA" as const, id: r.id, key: r.pfmeaNo, title: `${r.pfmeaNo} Rev.${r.revision} ${r.title}`, status: r.status, text: pfmeaText(r.items) })),
      plans.map((r) => ({ type: "CONTROL_PLAN" as const, id: r.id, key: r.planNo, title: `${r.planNo} Rev.${r.revision}`, status: r.status, text: r.phase })),
      fais.map((r) => ({ type: "FAI" as const, id: r.id, key: r.faiNo, title: r.faiNo, status: r.status, text: `${r.reason} ${r.rejectReason ?? ""}` })),
      apqps.map((r) => ({ type: "APQP" as const, id: r.id, key: r.projectNo, title: `${r.projectNo} ${r.title}`, status: r.status, text: `phase ${r.currentPhase}` })),
      ppaps.map((r) => ({ type: "PPAP" as const, id: r.id, key: r.ppapNo, title: r.ppapNo, status: r.status, grade: `L${r.level}`, text: r.customerNote, mask: [r.customerCode] })),
      changes.map((r) => ({ type: "CHANGE" as const, id: r.id, key: r.changeNo, title: `${r.changeNo} ${r.title}`, status: r.status, grade: r.category, text: r.description, mask: r.supplierCode ? [r.supplierCode] : [] })),
      copqs.map((r) => ({ type: "COPQ" as const, id: r.id, key: r.id, title: `${r.period} ${r.category} ${r.element}`, status: r.sourceType, text: `${Number(r.amount)} ${r.memo ?? ""}`, mask: r.supplierCode ? [r.supplierCode] : [] })),
    ]);
  }

  private async call(prompt: string, records: Excerpt[]) {
    if (!this.provider) throw new ServiceUnavailableException("AI-assistant is disabled");
    const started = Date.now();
    try { return { raw: await this.provider.answer({ prompt, records }), latencyMs: Date.now() - started }; }
    catch (error) { this.logger.warn(`assistant provider failed: ${error instanceof Error ? error.message : "unknown"}`); throw new BadGatewayException("AI provider failed"); }
  }

  private save(actor: ActorContext, kind: string, question: string, answer: string, citations: unknown, dropped: unknown, latencyMs: number, recordCount: number) {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.assistantExchange.create({ data: { id: uuidv7(), companyCode: actor.companyCode, actorId: actor.actorId, kind, question, answer, citations: json(citations), droppedCitations: json(dropped), provider: this.provider!.name, model: this.provider!.model, latencyMs, recordCount } });
      await this.platform.audit(actor, "CREATE", "AssistantExchange", row.id, `${kind} ${question.slice(0, 180)}`, tx);
      return row;
    });
  }

  async ask(actor: ActorContext, question: string) {
    if (!this.provider) throw new ServiceUnavailableException("AI-assistant is disabled");
    const keywords = extractKeywords(question);
    const excerpts = keywords.length ? (await this.collect(actor, keywords)).map(toExcerpt) : [];
    // 기록이 없으면 외부 전송 없이 안내 답변만 남긴다.
    const { raw, latencyMs } = excerpts.length ? await this.call(buildPrompt(question, excerpts), excerpts) : { raw: NO_RECORDS, latencyMs: 0 };
    const { answer, citations, droppedCitations } = excerpts.length ? verifyCitations(raw, excerpts) : { answer: raw, citations: [], droppedCitations: [] };
    const row = await this.save(actor, "QA", question, answer, citations, droppedCitations, latencyMs, excerpts.length);
    return { id: row.id, answer, citations, droppedCitations, provider: row.provider, model: row.model, latencyMs, recordCount: row.recordCount };
  }

  // 초안: 유사 사례(DRAFT_SCOPE 유형)를 키워드로 찾아 함께 보낸다. 사례가 없어도 상황 설명만으로 초안을 만든다. NCR 코드는 카탈로그 밖 코드를 버린다.
  async draft(actor: ActorContext, kind: DraftKind, situation: string) {
    if (!this.provider) throw new ServiceUnavailableException("AI-assistant is disabled");
    const catalog = kind === "NCR_CODE" ? await this.prisma.defectCatalogItem.findMany({ where: { companyCode: actor.companyCode, kind: "DEFECT", active: true }, orderBy: { code: "asc" }, take: 300, select: { code: true, name: true } }) : [];
    if (kind === "NCR_CODE" && !catalog.length) throw new UnprocessableEntityException("No active defect codes in catalog");
    const keywords = extractKeywords(situation);
    const excerpts = keywords.length ? (await this.collect(actor, keywords, DRAFT_SCOPE[kind])).map(toExcerpt) : [];
    const { raw, latencyMs } = await this.call(buildDraftPrompt(kind, situation, excerpts, catalog), excerpts);
    if (kind === "NCR_CODE") {
      const { suggestions, dropped } = parseCodeSuggestions(raw, catalog);
      const answer = suggestions.map((s) => `${s.code} ${s.name} — ${s.reason}`).join("\n") || "카탈로그에서 맞는 코드를 찾지 못했습니다.";
      const row = await this.save(actor, kind, situation, answer, suggestions, dropped, latencyMs, excerpts.length);
      return { id: row.id, kind, answer, suggestions, citations: [], droppedCitations: dropped, provider: row.provider, model: row.model, latencyMs, recordCount: row.recordCount };
    }
    const { answer, citations, droppedCitations } = verifyCitations(raw, excerpts);
    const row = await this.save(actor, kind, situation, answer, citations, droppedCitations, latencyMs, excerpts.length);
    return { id: row.id, kind, answer, citations, droppedCitations, provider: row.provider, model: row.model, latencyMs, recordCount: row.recordCount };
  }

  // 해석: 서버가 집계한 사실(facts)만 보낸다. facts에 없는 숫자는 unverifiedNumbers로 표시한다(판정·승인 아님).
  async insight(actor: ActorContext, dto: InsightDto) {
    if (!this.provider) throw new ServiceUnavailableException("AI-assistant is disabled");
    const kind = dto.kind as InsightKind;
    const { facts, subject } = await this.facts(actor, kind, dto);
    const { raw, latencyMs } = await this.call(buildInsightPrompt(kind, facts), []);
    const answer = raw.trim();
    const unverified = unverifiedNumbers(answer, facts);
    const row = await this.save(actor, kind, subject, answer, [], unverified, latencyMs, 0);
    return { id: row.id, kind, answer, unverifiedNumbers: unverified, facts, provider: row.provider, model: row.model, latencyMs };
  }

  private async facts(actor: ActorContext, kind: InsightKind, dto: InsightDto): Promise<{ facts: string; subject: string }> {
    const c = actor.companyCode;
    if (kind === "SPC") {
      if (!dto.specificationCode || !dto.characteristicCode) throw new UnprocessableEntityException("specificationCode and characteristicCode are required");
      const ch = await this.spc.variableChart(actor, dto.specificationCode, dto.characteristicCode);
      const signals = await this.prisma.spcSignal.findMany({ where: { companyCode: c, specificationCode: dto.specificationCode, characteristicCode: dto.characteristicCode }, orderBy: { createdAt: "desc" }, take: 10, select: { rules: true, value: true, status: true, createdAt: true } });
      const points = (ch.points as { value?: number; rules?: number[] }[]).slice(-15);
      return {
        subject: `SPC ${dto.specificationCode}/${dto.characteristicCode}`,
        facts: [
          `특성: ${ch.characteristicCode} ${ch.name} (단위 ${ch.unit ?? "-"}), 관리도 ${ch.chart}, 부분군 ${ch.subgroupSize}, SPC ${ch.spcEnabled ? "사용" : "미사용"}`,
          `규격: LSL ${ch.lowerSpecLimit ?? "-"}, USL ${ch.upperSpecLimit ?? "-"}`,
          `관리한계: ${ch.limits ? `CL ${ch.limits.center}, UCL ${ch.limits.ucl}, LCL ${ch.limits.lcl}` : "점 부족으로 미산출"} (최소 점수 ${ch.minPoints}, 현재 ${ch.points.length})`,
          `공정능력: ${ch.capability ? JSON.stringify(ch.capability) : "-"}`,
          `최근 점(오래된→최신): ${points.map((p) => `${p.value}${p.rules?.length ? `(규칙 ${p.rules.join("/")})` : ""}`).join(", ") || "-"}`,
          `최근 신호 ${signals.length}건: ${signals.map((s) => `${s.createdAt.toISOString().slice(0, 10)} 값 ${s.value} 규칙 ${s.rules.join("/")} ${s.status}`).join("; ") || "없음"}`,
        ].join("\n"),
      };
    }
    if (!this.isReader(actor)) throw new ForbiddenException("COPQ and briefing insights require a reader role");
    if (kind === "COPQ") {
      const s = await this.copq.summary(actor, { from: dto.from, to: dto.to });
      // 협력사 코드는 순위 라벨로 바꿔 보낸다(마스킹).
      return {
        subject: `COPQ ${s.from}~${s.to}`,
        facts: [
          `기간 ${s.from}~${s.to}`,
          ...s.months.map((m) => `월 ${JSON.stringify(m)}`),
          `불량 코드 Pareto: ${s.pareto.defects.slice(0, 5).map((p) => `${p.key} ${p.amount} (누적 ${p.cumulativePercent}%)`).join(", ") || "-"}`,
          `협력사 Pareto: ${s.pareto.suppliers.slice(0, 5).map((p, i) => `협력사#${i + 1} ${p.amount} (누적 ${p.cumulativePercent}%)`).join(", ") || "-"}`,
        ].join("\n"),
      };
    }
    const now = new Date();
    const group = (rows: { status: string; _count: { _all: number } }[]) => rows.map((r) => `${r.status} ${r._count._all}`).join(", ") || "0";
    const [ncr, capa, complaint, overdue, signals, findings] = await Promise.all([
      this.prisma.nonconformance.groupBy({ by: ["status"], where: { companyCode: c }, _count: { _all: true } }),
      this.prisma.capa.groupBy({ by: ["status"], where: { companyCode: c }, _count: { _all: true } }),
      this.prisma.complaint.groupBy({ by: ["status"], where: { companyCode: c }, _count: { _all: true } }),
      this.prisma.qualityAction.groupBy({ by: ["status"], where: { companyCode: c, dueDate: { lt: now } }, _count: { _all: true } }),
      this.prisma.spcSignal.count({ where: { companyCode: c, status: "OPEN" } }),
      this.prisma.auditFinding.groupBy({ by: ["status"], where: { companyCode: c }, _count: { _all: true } }),
    ]);
    return {
      subject: `BRIEFING ${now.toISOString().slice(0, 10)}`,
      facts: [`기준일 ${now.toISOString().slice(0, 10)}`, `NCR 상태별: ${group(ncr)}`, `CAPA 상태별: ${group(capa)}`, `고객 불만 상태별: ${group(complaint)}`, `기한 지난 품질 조치 상태별: ${group(overdue)}`, `미확인 SPC 신호: ${signals}`, `감사 지적 상태별: ${group(findings)}`].join("\n"),
    };
  }

  // 초안을 화면에 옮겨 쓴 뒤 "사용" 표시(본인 초안만, 재호출은 그대로 반환).
  async markUsed(actor: ActorContext, id: string) {
    const row = await this.get(actor, id);
    if (!(DRAFT_KINDS as readonly string[]).includes(row.kind)) throw new UnprocessableEntityException("Only drafts can be marked as used");
    if (row.usedAt) return row;
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.assistantExchange.update({ where: { id: row.id }, data: { usedAt: new Date() } });
      await this.platform.audit(actor, "USE_DRAFT", "AssistantExchange", row.id, row.kind, tx);
      return updated;
    });
  }

  list(actor: ActorContext) {
    return this.prisma.assistantExchange.findMany({ where: { companyCode: actor.companyCode, actorId: actor.actorId }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, kind: true, question: true, provider: true, recordCount: true, usedAt: true, createdAt: true } });
  }

  async get(actor: ActorContext, id: string) {
    const row = await this.prisma.assistantExchange.findFirst({ where: { id, companyCode: actor.companyCode, actorId: actor.actorId } });
    if (!row) throw new NotFoundException("Conversation not found");
    return row;
  }
}
