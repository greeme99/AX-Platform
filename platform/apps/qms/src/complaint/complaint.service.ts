// 고객 불만 접수·8D 단계 완료·다건 묶기, 협력사 SCAR 발행·응답·검토(직무분리), 협력사 평가표 집계를 감사로그와 함께 처리한다(P6, DEC-QMS-WEB-030).
import { PlmProductClient } from "../plm/plm-product.client";
import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma, Severity } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { CopqService } from "../copq/copq.service";
import { DefectService } from "../defect/defect.service";
import { PrismaService } from "../prisma/prisma";
import { SupplierMessageService } from "../supplier/message.service";
import type { ComplaintQueryDto, CreateComplaintDto, CreateScarDto, GroupComplaintsDto, ScarResponseDto, ScarReviewDto, ScarQueryDto, ScorecardQueryDto } from "./complaint.dto";
import { assertNextStage, currentOverdue, type EightDStage, scorecardRange, type StageMap, stageTimeline, supplierScore } from "./complaint.policy";

const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const json = (value: unknown) => value as Prisma.InputJsonValue;
const FUTURE_SKEW = 5 * 60_000;
const MAX_SCAR_REJECTIONS = 10; // CLOSED 전 reviews는 모두 반려다.
// 묶인 자식·종결 불만은 자기 8D를 진행하지 않으므로 미완료 단계를 기한 초과로 표시하지 않는다(목록 current와 일치).
const timelineOf = (row: { receivedAt: Date; stages: Prisma.JsonValue; status: string; parentComplaintId: string | null }) => {
  const timeline = stageTimeline(row.receivedAt, row.stages as StageMap, new Date());
  return row.parentComplaintId || row.status === "CLOSED" ? timeline.map((s) => (s.completed ? s : { ...s, overdue: false })) : timeline;
};
type ScarResponse ={ containment: string; rootCause: string; correctiveAction: string; preventiveAction?: string; respondedAt: string; enteredBy: string; channel?: "PORTAL" };

@Injectable()
export class ComplaintService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly defects: DefectService, private readonly plm: PlmProductClient, private readonly copq: CopqService, private readonly supplierMessages: SupplierMessageService) {}

  // ── 고객 불만 ──
  async listComplaints(actor: ActorContext, query: ComplaintQueryDto) {
    // overdue=true는 기한 초과 후보(미종결·묶이지 않음)만 오래된 순으로 가져와 500건 상한에 최근 건이 밀어내지 않게 한다.
    const overdueOnly = query.overdue === "true";
    const rows = await this.prisma.complaint.findMany({
      where: { companyCode: actor.companyCode, status: query.status, customerCode: query.customerCode, ...(overdueOnly ? { AND: [{ status: { not: "CLOSED" } }], parentComplaintId: null } : {}) },
      orderBy: { receivedAt: overdueOnly ? "asc" : "desc" }, take: 500,
    });
    const now = new Date();
    const list = rows.map((r) => ({ ...r, current: r.status === "CLOSED" || r.parentComplaintId ? { stage: null, dueAt: null, overdue: false } : currentOverdue(r.receivedAt, r.stages as StageMap, now) }));
    return overdueOnly ? list.filter((r) => r.current.overdue) : list;
  }

  async getComplaint(actor: ActorContext, id: string) {
    const row = await this.prisma.complaint.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("Complaint not found");
    const brief = { id: true, complaintNo: true, customerCode: true, status: true, receivedAt: true } as const;
    const [children, parent] = await Promise.all([
      this.prisma.complaint.findMany({ where: { companyCode: actor.companyCode, parentComplaintId: id }, select: brief, orderBy: { receivedAt: "asc" } }),
      row.parentComplaintId ? this.prisma.complaint.findFirst({ where: { id: row.parentComplaintId, companyCode: actor.companyCode }, select: brief }) : null,
    ]);
    return { ...row, timeline: timelineOf(row), children, parent };
  }

  async createComplaint(actor: ActorContext, dto: CreateComplaintDto) {
    const receivedAt = new Date(dto.receivedAt);
    if (receivedAt.getTime() > Date.now() + FUTURE_SKEW) throw new UnprocessableEntityException("receivedAt cannot be in the future");
    await this.defects.assertCodes(actor.companyCode, { defectCodes: dto.defectCodes });
    await this.plm.assertProduct(actor.companyCode, dto.productId);
    if (dto.nonconformanceId && !(await this.prisma.nonconformance.count({ where: { id: dto.nonconformanceId, companyCode: actor.companyCode } }))) throw new UnprocessableEntityException("Nonconformance not found");
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.complaint.create({ data: { id: uuidv7(), companyCode: actor.companyCode, complaintNo: dto.complaintNo, customerCode: dto.customerCode, customerReference: dto.customerReference, productId: dto.productId, lotNo: dto.lotNo, defectCodes: dto.defectCodes ?? [], description: dto.description, quantity: dto.quantity, severity: dto.severity as Severity, receivedAt, nonconformanceId: dto.nonconformanceId, createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`Complaint ${dto.complaintNo} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "Complaint", row.id, dto.complaintNo, tx, { after: row });
      return row;
    });
  }

  // 단계는 순서대로 한 번만 완료한다. D8 완료가 종결이며, 묶인 자식 불만도 함께 종결된다.
  async completeStage(actor: ActorContext, id: string, stage: EightDStage, rawVersion: string | undefined, summary: string) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.complaint.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!row) throw new NotFoundException("Complaint not found");
      if (row.status === "CLOSED") throw new ConflictException("Complaint is closed");
      if (row.parentComplaintId) throw new UnprocessableEntityException("A grouped complaint follows the 8D of its parent complaint");
      const stages = row.stages as StageMap;
      assertNextStage(stages, stage);
      const now = new Date();
      const next = { ...stages, [stage]: { summary, completedAt: now.toISOString(), completedBy: actor.actorId } };
      const closing = stage === "D8";
      const result = await tx.complaint.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { stages: json(next), status: closing ? "CLOSED" : "IN_PROGRESS", ...(closing ? { closedAt: now, closedBy: actor.actorId } : {}), version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      if (closing) {
        // 자식 종결도 자식 id로 감사 추적되도록 건마다 기록한다.
        const open = await tx.complaint.findMany({ where: { companyCode: actor.companyCode, parentComplaintId: id, status: { not: "CLOSED" } }, select: { id: true, status: true, complaintNo: true } });
        await tx.complaint.updateMany({ where: { id: { in: open.map((c) => c.id) }, companyCode: actor.companyCode }, data: { status: "CLOSED", closedAt: now, closedBy: actor.actorId, version: { increment: 1 } } });
        for (const c of open) await this.platform.audit(actor, "CLOSE", "Complaint", c.id, `closed with parent ${row.complaintNo}`, tx, { before: { status: c.status }, after: { status: "CLOSED", parentComplaintId: id } });
      }
      // summary(최대 4000자)는 AuditLog.reason(2000자)을 넘을 수 있어 after에 둔다.
      await this.platform.audit(actor, closing ? "CLOSE" : `STAGE_${stage}`, "Complaint", id, stage, tx, { before: { status: row.status, stage }, after: { status: closing ? "CLOSED" : "IN_PROGRESS", summary } });
      return this.getComplaintTx(tx, actor, id);
    });
  }

  // 같은 원인으로 보이는 불만을 하나의 8D로 묶는다. 자식은 8D를 시작하지 않았고 다른 묶음에 속하지 않아야 한다.
  async groupComplaints(actor: ActorContext, id: string, rawVersion: string | undefined, dto: GroupComplaintsDto) {
    const expected = parseVersion(rawVersion);
    if (dto.complaintIds.includes(id)) throw new UnprocessableEntityException("A complaint cannot be grouped under itself");
    return this.prisma.$transaction(async (tx) => {
      // 부모·자식 행을 id 순으로 잠근 뒤 검증한다. 다른 부모로의 동시 묶기가 깊이 2·순환을 만들지 못하게 직렬화.
      const ids = [id, ...dto.complaintIds].sort();
      await tx.$queryRaw`SELECT id FROM qms.complaints WHERE company_code = ${actor.companyCode} AND id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
      const parent = await tx.complaint.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!parent) throw new NotFoundException("Complaint not found");
      if (parent.status === "CLOSED") throw new ConflictException("Complaint is closed");
      if (parent.parentComplaintId) throw new UnprocessableEntityException("A grouped complaint cannot be a group parent");
      const children = await tx.complaint.findMany({ where: { id: { in: dto.complaintIds }, companyCode: actor.companyCode } });
      if (children.length !== dto.complaintIds.length) throw new UnprocessableEntityException("Every grouped complaint must exist in this company");
      for (const c of children) {
        if (c.status !== "OPEN" || Object.keys(c.stages as StageMap).length) throw new UnprocessableEntityException(`Complaint ${c.complaintNo} has already started its 8D`);
        if (c.parentComplaintId) throw new UnprocessableEntityException(`Complaint ${c.complaintNo} is already grouped`);
      }
      if (await tx.complaint.count({ where: { companyCode: actor.companyCode, parentComplaintId: { in: dto.complaintIds } } })) throw new UnprocessableEntityException("A group parent cannot be grouped under another complaint");
      const result = await tx.complaint.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      const grouped = await tx.complaint.updateMany({ where: { id: { in: dto.complaintIds }, companyCode: actor.companyCode, parentComplaintId: null, status: "OPEN" }, data: { parentComplaintId: id, version: { increment: 1 } } });
      if (grouped.count !== dto.complaintIds.length) throw new ConflictException("A grouped complaint changed concurrently");
      await this.platform.audit(actor, "GROUP", "Complaint", id, `${children.length} complaints`, tx, { after: { children: children.map((c) => ({ id: c.id, complaintNo: c.complaintNo })) } });
      for (const c of children) await this.platform.audit(actor, "GROUP_INTO", "Complaint", c.id, `grouped under ${parent.complaintNo}`, tx, { before: { parentComplaintId: null }, after: { parentComplaintId: id } });
      return this.getComplaintTx(tx, actor, id);
    });
  }

  private async getComplaintTx(tx: Prisma.TransactionClient, actor: ActorContext, id: string) {
    const row = await tx.complaint.findFirstOrThrow({ where: { id, companyCode: actor.companyCode } });
    const children = await tx.complaint.findMany({ where: { companyCode: actor.companyCode, parentComplaintId: id }, select: { id: true, complaintNo: true, customerCode: true, status: true, receivedAt: true }, orderBy: { receivedAt: "asc" } });
    return { ...row, timeline: timelineOf(row), children, parent: null };
  }

  // ── SCAR ──
  async listScars(actor: ActorContext, query: ScarQueryDto) {
    const rows = await this.prisma.scar.findMany({ where: { companyCode: actor.companyCode, status: query.status, supplierCode: query.supplierCode }, orderBy: { createdAt: "desc" }, take: 500 });
    const now = Date.now();
    return rows.map((r) => ({ ...r, overdue: r.status === "ISSUED" && r.dueAt.getTime() < now }));
  }

  async getScar(actor: ActorContext, id: string) {
    const row = await this.prisma.scar.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("SCAR not found");
    return { ...row, overdue: row.status === "ISSUED" && row.dueAt.getTime() < Date.now() };
  }

  async createScar(actor: ActorContext, dto: CreateScarDto) {
    const dueAt = new Date(dto.dueAt);
    if (dueAt.getTime() <= Date.now()) throw new UnprocessableEntityException("dueAt must be in the future");
    if (dueAt.getTime() > Date.now() + 366 * 86_400_000) throw new UnprocessableEntityException("dueAt cannot be more than a year away");
    if (dto.nonconformanceId && !(await this.prisma.nonconformance.count({ where: { id: dto.nonconformanceId, companyCode: actor.companyCode } }))) throw new UnprocessableEntityException("Nonconformance not found");
    if (dto.complaintId && !(await this.prisma.complaint.count({ where: { id: dto.complaintId, companyCode: actor.companyCode } }))) throw new UnprocessableEntityException("Complaint not found");
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.scar.create({ data: { id: uuidv7(), companyCode: actor.companyCode, scarNo: dto.scarNo, supplierCode: dto.supplierCode, title: dto.title, description: dto.description, nonconformanceId: dto.nonconformanceId, complaintId: dto.complaintId, dueAt, issuedBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`SCAR ${dto.scarNo} already exists`) : error; });
      await this.platform.audit(actor, "ISSUE", "Scar", row.id, dto.scarNo, tx, { after: row });
      await this.supplierMessages.enqueue(tx, [{ companyCode: actor.companyCode, supplierCode: row.supplierCode, kind: "SCAR_ISSUED", title: `SCAR ${row.scarNo} 발행: ${row.title}`, link: `/scars/${row.id}`, dedupeKey: `scar:${row.id}:issued` }]);
      return row;
    });
  }

  // 협력사 응답은 사내 엔지니어가 대리 입력하거나, 협력사가 포털에서 직접 입력한다(channel=PORTAL, DEC-QMS-WEB-049-4).
  async respondScar(actor: ActorContext, id: string, rawVersion: string | undefined, dto: ScarResponseDto, channel?: "PORTAL") {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.scar.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!row) throw new NotFoundException("SCAR not found");
      if (row.status !== "ISSUED") throw new ConflictException(`SCAR is ${row.status}; only an issued SCAR takes a response`);
      // 반려한 검토자가 재응답을 입력하면 검토와 응답이 한 사람에게 섞인다(직무분리).
      if ((row.reviews as { reviewedBy: string }[]).some((r) => r.reviewedBy === actor.actorId)) throw new ForbiddenException("A reviewer of this SCAR cannot enter its response");
      const now = new Date();
      const response: ScarResponse = { containment: dto.containment, rootCause: dto.rootCause, correctiveAction: dto.correctiveAction, ...(dto.preventiveAction ? { preventiveAction: dto.preventiveAction } : {}), respondedAt: now.toISOString(), enteredBy: actor.actorId, ...(channel ? { channel } : {}) };
      const result = await tx.scar.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { status: "RESPONDED", responses: json([...(row.responses as ScarResponse[]), response]), firstRespondedAt: row.firstRespondedAt ?? now, version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, "RESPOND", "Scar", id, undefined, tx, { after: response });
      return this.getScarTx(tx, actor, id);
    });
  }

  // 검토는 발행자와 응답 입력자가 아닌 검토자가 한다(직무분리). 반려하면 다시 응답을 받는다.
  async reviewScar(actor: ActorContext, id: string, rawVersion: string | undefined, dto: ScarReviewDto) {
    const expected = parseVersion(rawVersion);
    if (dto.result === "REJECTED" && !dto.comment) throw new UnprocessableEntityException("comment is required to reject a SCAR response");
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.scar.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!row) throw new NotFoundException("SCAR not found");
      if (row.status !== "RESPONDED") throw new ConflictException(`SCAR is ${row.status}; only a responded SCAR can be reviewed`);
      const responses = row.responses as ScarResponse[];
      // 반려→재응답 주기에서도 이전 응답 입력자가 검토하지 못하도록 전체 이력과 비교한다.
      if (actor.actorId === row.issuedBy || responses.some((r) => r.enteredBy === actor.actorId)) throw new ForbiddenException("The issuer or anyone who entered a response cannot review this SCAR");
      // ponytail: 반려 상한 고정 10회, 초과 시 에스컬레이션(새 SCAR·NCR)으로 넘긴다. 협력사별 정책이 생기면 설정으로.
      if (dto.result === "REJECTED" && (row.reviews as unknown[]).length >= MAX_SCAR_REJECTIONS) throw new UnprocessableEntityException(`A SCAR can be rejected at most ${MAX_SCAR_REJECTIONS} times; escalate with a new SCAR`);
      const now = new Date();
      const accepted = dto.result === "ACCEPTED";
      const review = { result: dto.result, comment: dto.comment ?? null, reviewedAt: now.toISOString(), reviewedBy: actor.actorId };
      const result = await tx.scar.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { status: accepted ? "CLOSED" : "ISSUED", reviews: json([...(row.reviews as unknown[]), review]), ...(accepted ? { closedAt: now, closedBy: actor.actorId } : {}), version: { increment: 1 } } });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, accepted ? "CLOSE" : "REJECT", "Scar", id, dto.comment, tx, { after: review });
      await this.supplierMessages.enqueue(tx, [{ companyCode: actor.companyCode, supplierCode: row.supplierCode, kind: accepted ? "SCAR_CLOSED" : "SCAR_REJECTED", title: accepted ? `SCAR ${row.scarNo} 종결` : `SCAR ${row.scarNo} 응답 반려: 재응답 필요`, link: `/scars/${id}`, dedupeKey: `scar:${id}:${accepted ? "closed" : `rejected:${(row.reviews as unknown[]).length + 1}`}` }]);
      return this.getScarTx(tx, actor, id);
    });
  }

  private async getScarTx(tx: Prisma.TransactionClient, actor: ActorContext, id: string) {
    const row = await tx.scar.findFirstOrThrow({ where: { id, companyCode: actor.companyCode } });
    return { ...row, overdue: row.status === "ISSUED" && row.dueAt.getTime() < Date.now() };
  }

  // ── 협력사 평가표 ──
  // PPM = 수입검사 Lot에 연결된 NCR 영향 수량 / 수입 수량 × 10⁶. SCAR는 기간 안에 발행된 것만 센다.
  // only: 협력사 코드 하나로 좁힌다(포털 본인 평가표). 이때 COPQ·구상 금액은 조회도 노출도 하지 않는다(DEC-QMS-WEB-049-5).
  async scorecard(actor: ActorContext, query: ScorecardQueryDto, only?: string) {
    const { start, end } = scorecardRange(query.from, query.to);
    const lotWhere = { companyCode: actor.companyCode, inspectionType: "INCOMING" as const, supplierCode: only ?? { not: null }, createdAt: { gte: start, lt: end } };
    const [lots, rejected, ncr, scars, costs] = await Promise.all([
      this.prisma.inspectionLot.groupBy({ by: ["supplierCode"], where: lotWhere, _count: { _all: true }, _sum: { quantity: true } }),
      this.prisma.inspectionLot.groupBy({ by: ["supplierCode"], where: { ...lotWhere, decision: "FAIL" }, _count: { _all: true } }),
      this.prisma.$queryRaw<{ supplier_code: string; qty: Prisma.Decimal | null }[]>`SELECT l.supplier_code, SUM(n.quantity) AS qty FROM qms.nonconformances n JOIN qms.inspection_lots l ON l.id = n.inspection_lot_id
        WHERE n.company_code = ${actor.companyCode} AND l.company_code = ${actor.companyCode} AND l.inspection_type = 'INCOMING' AND l.supplier_code IS NOT NULL AND (${only ?? null}::text IS NULL OR l.supplier_code = ${only ?? null}) AND l.created_at >= ${start} AND l.created_at < ${end} GROUP BY l.supplier_code`,
      this.prisma.scar.findMany({ where: { companyCode: actor.companyCode, createdAt: { gte: start, lt: end }, ...(only ? { supplierCode: only } : {}) }, select: { supplierCode: true, dueAt: true, firstRespondedAt: true, status: true }, take: 20_000 }),
      only ? Promise.resolve(new Map<string, never>()) : this.copq.supplierCosts(actor.companyCode, start, end),
    ]);
    const now = Date.now();
    const suppliers = new Set<string>([...(only ? [only] : []), ...lots.map((l) => l.supplierCode!), ...scars.map((s) => s.supplierCode), ...costs.keys()]);
    const rows = [...suppliers].map((code) => {
      const lot = lots.find((l) => l.supplierCode === code);
      const mine = scars.filter((s) => s.supplierCode === code);
      // 기한 내 응답률 분모는 응답했거나 기한이 지난 SCAR. 아직 기한이 안 온 미응답 건은 판정하지 않는다.
      const due = mine.filter((s) => s.firstRespondedAt || s.dueAt.getTime() < now);
      return {
        supplierCode: code,
        ...supplierScore({
          receivedQty: Number(lot?._sum.quantity ?? 0), nonconformingQty: Number(ncr.find((n) => n.supplier_code === code)?.qty ?? 0),
          lotsInspected: lot?._count._all ?? 0, lotsRejected: rejected.find((r) => r.supplierCode === code)?._count._all ?? 0,
          scarsIssued: mine.length, scarsDue: due.length, scarsOnTime: mine.filter((s) => s.firstRespondedAt && s.firstRespondedAt.getTime() <= s.dueAt.getTime()).length, scarsClosed: mine.filter((s) => s.status === "CLOSED").length,
        }),
        // DEC-QMS-WEB-045: 협력사 귀책 실패 비용(COPQ)·구상 청구/회수(면제 제외). 등급 산식에는 넣지 않는다.
        ...(only ? {} : (costs.get(code) ?? { copqAmount: 0, chargebackClaimed: 0, chargebackRecovered: 0 })),
      };
    });
    rows.sort((a, b) => (b.ppm ?? -1) - (a.ppm ?? -1) || a.supplierCode.localeCompare(b.supplierCode));
    return { from: start.toISOString(), to: end.toISOString(), suppliers: rows };
  }
}
