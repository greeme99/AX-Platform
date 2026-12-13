// 외부 식별자 추적 연결을 append-only로 기록하고 재귀 CTE로 역추적·순추적한 뒤 노드별 QMS 기록을 붙인다.
import { Injectable } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService, problem } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { CreateTraceLinkDto, TraceQueryDto } from "./genealogy.dto";
import { assertLinkable, buildTraceGraph, normalizeRef, refKey, type Direction, type LinkRow, type Ref } from "./genealogy.policy";

type LinkRecord = Prisma.TraceLinkGetPayload<object>;
const CYCLE_SCAN_DEPTH = 50;

@Injectable()
export class GenealogyService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  private view(link: LinkRecord) {
    return {
      id: link.id, companyCode: link.companyCode,
      parent: { sourceSystem: link.parentSystem, referenceType: link.parentType, referenceId: link.parentId },
      child: { sourceSystem: link.childSystem, referenceType: link.childType, referenceId: link.childId },
      quantity: link.quantity?.toString() ?? null, note: link.note, voidsLinkId: link.voidsLinkId, voidReason: link.voidReason,
      recordedBy: link.recordedBy, recordedAt: link.createdAt.toISOString(),
    };
  }

  // 무효 기록과 무효화된 원기록을 제외한 활성 연결만 따라간다. 경로 배열로 순환을 끊는다.
  private walk(companyCode: string, root: Ref, direction: Direction, maxDepth: number, tx: Prisma.TransactionClient | PrismaService = this.prisma) {
    const [from, to] = direction === "backward" ? ["parent", "child"] : ["child", "parent"];
    const col = (side: string, field: string) => Prisma.raw(`${side}_${field}`);
    return tx.$queryRaw<LinkRow[]>`
      WITH RECURSIVE active AS (
        SELECT l.* FROM qms.trace_links l
        WHERE l.company_code = ${companyCode} AND l.voids_link_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM qms.trace_links v WHERE v.voids_link_id = l.id)
      ), walk AS (
        SELECT a.*, 1 AS depth, ARRAY[a.id] AS path FROM active a
        WHERE a.${col(from, "system")} = ${root.sourceSystem} AND a.${col(from, "type")} = ${root.referenceType} AND a.${col(from, "id")} = ${root.referenceId}
        UNION ALL
        SELECT a.*, w.depth + 1, w.path || a.id FROM active a
        JOIN walk w ON a.${col(from, "system")} = w.${col(to, "system")} AND a.${col(from, "type")} = w.${col(to, "type")} AND a.${col(from, "id")} = w.${col(to, "id")}
        WHERE w.depth <= ${maxDepth} AND NOT a.id = ANY(w.path)
      )
      SELECT DISTINCT ON (id) id, parent_system AS "parentSystem", parent_type AS "parentType", parent_id AS "parentId",
        child_system AS "childSystem", child_type AS "childType", child_id AS "childId", depth::int AS depth
      FROM walk ORDER BY id, depth`;
  }

  async create(actor: ActorContext, dto: CreateTraceLinkDto) {
    const parent = normalizeRef(dto.parent);
    const child = normalizeRef(dto.child);
    try { assertLinkable(parent, child); } catch (error) { throw problem(422, "Invalid trace link", (error as Error).message); }
    return this.prisma.$transaction(async (tx) => {
      const samePair = await tx.traceLink.findMany({ where: { companyCode: actor.companyCode, parentSystem: parent.sourceSystem, parentType: parent.referenceType, parentId: parent.referenceId, childSystem: child.sourceSystem, childType: child.referenceType, childId: child.referenceId }, select: { id: true, voidsLinkId: true } });
      const voided = new Set(samePair.map((row) => row.voidsLinkId).filter(Boolean));
      const duplicate = samePair.find((row) => !row.voidsLinkId && !voided.has(row.id));
      if (duplicate) throw problem(409, "Trace link already exists", `Active link ${duplicate.id}`);
      // 하위의 하위 계보에 상위가 이미 있으면 순환이므로 거부한다.
      const descendants = await this.walk(actor.companyCode, child, "backward", CYCLE_SCAN_DEPTH, tx);
      if (descendants.some((row) => refKey({ sourceSystem: row.childSystem, referenceType: row.childType, referenceId: row.childId }) === refKey(parent))) {
        throw problem(422, "Invalid trace link", "Link would create a genealogy cycle");
      }
      const link = await tx.traceLink.create({ data: { id: uuidv7(), companyCode: actor.companyCode, parentSystem: parent.sourceSystem, parentType: parent.referenceType, parentId: parent.referenceId, childSystem: child.sourceSystem, childType: child.referenceType, childId: child.referenceId, quantity: dto.quantity, note: dto.note, recordedBy: actor.actorId } });
      await this.platform.audit(actor, "LINK", "TraceLink", link.id, dto.note, tx);
      return this.view(link);
    });
  }

  async void(actor: ActorContext, id: string, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const target = await tx.traceLink.findFirst({ where: { id, companyCode: actor.companyCode } });
      if (!target) throw problem(404, "Trace link not found");
      if (target.voidsLinkId) throw problem(422, "Invalid trace link", "A void record cannot be voided");
      if (await tx.traceLink.findUnique({ where: { voidsLinkId: id } })) throw problem(409, "Trace link already voided");
      const record = await tx.traceLink.create({ data: { id: uuidv7(), companyCode: actor.companyCode, parentSystem: target.parentSystem, parentType: target.parentType, parentId: target.parentId, childSystem: target.childSystem, childType: target.childType, childId: target.childId, quantity: target.quantity, voidsLinkId: id, voidReason: reason, recordedBy: actor.actorId } });
      await this.platform.audit(actor, "VOID", "TraceLink", id, reason, tx);
      return this.view(record);
    });
  }

  async trace(actor: ActorContext, query: TraceQueryDto) {
    const root = normalizeRef(query);
    const direction = query.direction ?? "backward";
    const maxDepth = query.depth ?? 10;
    const rows = await this.walk(actor.companyCode, root, direction, maxDepth);
    const graph = buildTraceGraph(root, rows, direction, maxDepth);
    const links = graph.linkIds.length ? await this.prisma.traceLink.findMany({ where: { id: { in: graph.linkIds } }, orderBy: { createdAt: "asc" } }) : [];
    const ids = [...new Set(graph.nodes.map((node) => node.ref.referenceId))];
    // 검사 Lot은 lotNo·serialNo 값으로, NCR은 영향 대상 참조 ID 또는 해당 검사 Lot으로 상관 연결한다(외부 원본 JOIN 없음).
    const lots = await this.prisma.inspectionLot.findMany({ where: { companyCode: actor.companyCode, OR: [{ lotNo: { in: ids } }, { serialNo: { in: ids } }] }, include: { measurements: { select: { measuredBy: true } } }, orderBy: { createdAt: "asc" } });
    const ncrs = await this.prisma.nonconformance.findMany({ where: { companyCode: actor.companyCode, OR: [{ inspectionLotId: { in: lots.map((lot) => lot.id) } }, ...ids.map((value) => ({ affectedReference: { path: ["referenceId"], equals: value } }))] }, orderBy: { createdAt: "asc" } });
    const nodes = graph.nodes.map(({ ref, depth }) => {
      const nodeLots = lots.filter((lot) => lot.lotNo === ref.referenceId || lot.serialNo === ref.referenceId);
      const nodeLotIds = new Set(nodeLots.map((lot) => lot.id));
      return {
      reference: ref, depth,
      inspectionLots: nodeLots.map((lot) => ({
        id: lot.id, inspectionType: lot.inspectionType, status: lot.status, decision: lot.decision, lotNo: lot.lotNo, serialNo: lot.serialNo,
        specificationRevision: lot.specificationRevision, inspectors: [...new Set(lot.measurements.map((m) => m.measuredBy))],
        completedAt: lot.status === "COMPLETED" ? lot.updatedAt.toISOString() : null,
      })),
      nonconformances: ncrs.filter((ncr) => (ncr.inspectionLotId && nodeLotIds.has(ncr.inspectionLotId)) || (ncr.affectedReference as { referenceId?: string } | null)?.referenceId === ref.referenceId)
        .map((ncr) => ({ id: ncr.id, severity: ncr.severity, status: ncr.status, description: ncr.description })),
      };
    });
    return { root, direction, maxDepth, truncated: graph.truncated, nodes, links: links.map((link) => this.view(link)) };
  }
}
