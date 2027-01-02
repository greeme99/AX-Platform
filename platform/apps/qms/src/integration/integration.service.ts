// MES·ERP 수신 이벤트(DEC-QMS-WEB-058-1). 원본을 보관하고(externalId 멱등), 정규화해 검사 Lot·부적합을 만든다. 실패는 FAILED로 남겨 재처리한다.
// ponytail: 처리는 요청 안에서 동기 실행하고 자동 재시도는 없다(수동 재처리), 업그레이드 경로: 릴레이 기반 자동 재시도(058-4 실패 큐).
import { ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { PlatformService, ProblemException } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import { QualityService } from "../quality/quality.service";
import type { InboundEventDto, InboundQueryDto } from "./integration.dto";
import { EVENT_ROLE, MAX_FUTURE_MS, normalizeInbound, payloadHash } from "./integration.policy";

const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const summary = { id: true, source: true, eventType: true, externalId: true, occurredAt: true, status: true, attempts: true, resultType: true, resultId: true, error: true, receivedBy: true, receivedAt: true, processedAt: true } as const;
const failure = (error: unknown) => {
  if (error instanceof ProblemException) return error.problem.detail ?? error.problem.title;
  if (error instanceof HttpException) { const b = error.getResponse(); const m = typeof b === "string" ? b : (b as { message?: string | string[] }).message; return Array.isArray(m) ? m.join("; ") : (m ?? error.message); }
  return "Processing failed"; // 내부 오류 상세는 노출하지 않는다.
};

@Injectable()
export class IntegrationService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService, private readonly quality: QualityService) {}

  // 새로 받으면 created=true. 같은 externalId+같은 내용의 재전송은 기존 결과를 그대로 돌려주고(created=false), 내용이 다르면 409.
  async receive(actor: ActorContext, dto: InboundEventDto): Promise<{ created: boolean; event: object }> {
    const need = EVENT_ROLE[dto.eventType];
    if (need && !actor.roles.includes(need)) throw new ForbiddenException(`${dto.eventType} requires ${need}`);
    if (new Date(dto.occurredAt).getTime() > Date.now() + MAX_FUTURE_MS) throw new ConflictException("occurredAt is in the future");
    normalizeInbound(dto.source, dto.eventType, dto.externalId, dto.payload); // 형식 오류는 저장하지 않고 422
    const hash = payloadHash(dto.eventType, dto.occurredAt, dto.payload);
    const key = { companyCode: actor.companyCode, source: dto.source, externalId: dto.externalId };
    const existing = await this.prisma.integrationInboundEvent.findUnique({ where: { companyCode_source_externalId: key }, select: { ...summary, payloadHash: true } });
    if (existing) {
      if (existing.payloadHash !== hash) throw new ConflictException("externalId was already received with different content");
      const { payloadHash: _h, ...row } = existing; return { created: false, event: row };
    }
    let id: string;
    try {
      id = (await this.prisma.$transaction(async (tx) => {
        const row = await tx.integrationInboundEvent.create({ data: { id: uuidv7(), ...key, eventType: dto.eventType, occurredAt: new Date(dto.occurredAt), payloadHash: hash, payload: dto.payload as Prisma.InputJsonValue, status: "RECEIVED", receivedBy: actor.actorId }, select: { id: true } });
        await this.platform.audit(actor, "RECEIVE", "IntegrationInboundEvent", row.id, undefined, tx, { after: { source: dto.source, eventType: dto.eventType, externalId: dto.externalId } });
        return row;
      })).id;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.receive(actor, dto); // 동시 수신: 먼저 저장된 행을 읽어 같은 규칙으로 판정한다
    }
    return { created: true, event: await this.process(actor, id) };
  }

  // 정규화 후 QMS 기록 생성. 도메인 오류(PLM 제품 없음·협력사 보류 등)는 FAILED로 남기고 재처리할 수 있다.
  private async process(actor: ActorContext, id: string) {
    const row = await this.prisma.integrationInboundEvent.findUniqueOrThrow({ where: { id } });
    try {
      const n = normalizeInbound(row.source, row.eventType, row.externalId, row.payload as Record<string, unknown>);
      const created = n.kind === "LOT" ? await this.quality.createLot(actor, n.dto as never) : await this.quality.createNcr(actor, n.dto as never);
      return this.prisma.integrationInboundEvent.update({ where: { id }, data: { status: "PROCESSED", attempts: { increment: 1 }, resultType: n.kind === "LOT" ? "InspectionLot" : "Nonconformance", resultId: created.id, error: null, processedAt: new Date() }, select: summary });
    } catch (error) {
      return this.prisma.integrationInboundEvent.update({ where: { id }, data: { status: "FAILED", attempts: { increment: 1 }, error: failure(error).slice(0, 500) }, select: summary });
    }
  }

  async reprocess(actor: ActorContext, id: string) {
    const row = await this.prisma.integrationInboundEvent.findFirst({ where: { id, companyCode: actor.companyCode }, select: { status: true, eventType: true } });
    if (!row) throw new NotFoundException("Inbound event not found");
    if (row.status !== "FAILED") throw new ConflictException("Only a FAILED event can be reprocessed");
    // 재처리 실행자의 권한이 이벤트 처리 역할을 대신하도록 역할을 맞춘다(승인자·엔지니어만 호출 가능).
    const result = await this.process({ ...actor, roles: [...actor.roles, EVENT_ROLE[row.eventType]] }, id);
    await this.platform.audit(actor, "REPROCESS", "IntegrationInboundEvent", id, undefined, this.prisma, { after: { status: result.status, attempts: result.attempts } });
    return result;
  }

  list(actor: ActorContext, q: InboundQueryDto) {
    return this.prisma.integrationInboundEvent.findMany({ where: { companyCode: actor.companyCode, ...(q.status ? { status: q.status } : {}), ...(q.source ? { source: q.source } : {}), ...(q.eventType ? { eventType: q.eventType } : {}) }, orderBy: { receivedAt: "desc" }, take: q.limit ?? 50, select: summary });
  }

  async get(actor: ActorContext, id: string) {
    const row = await this.prisma.integrationInboundEvent.findFirst({ where: { id, companyCode: actor.companyCode }, select: { ...summary, payload: true } });
    if (!row) throw new NotFoundException("Inbound event not found");
    return row;
  }
}
