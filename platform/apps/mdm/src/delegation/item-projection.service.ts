// PLM→MDM 품목 투영 서비스 (ADR-023, 문서 23 §3.2).
//
// 설계 요지.
//   - MDM은 자기 id(uuidv7)를 계속 채번한다. PLM UUID는 sourceRefId로 보존한다(W-2).
//   - 멱등 3층. Idempotency-Key(컨트롤러 계층) / (sourceSystem,sourceRefId) 유니크 / revisionCode 단조 검사(W-3).
//   - com.ax.mdm.* 는 MDM만 발행한다. PLM은 발행하지 않는다(W-4).
import { Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { MDM_EVENT_TYPES } from '@ax/event-schema';
import type { ItemPayload, ItemType, MasterStatus } from '@ax/event-schema';
import type { Item, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EventPublisher } from '../common/event-publisher';
import { ProblemException } from '../common/problem';
import { ItemProjectionDto, type ItemProjectionResult, type ProjectionAction } from './dto/item-projection.dto';

const PROBLEM_BASE = 'https://ax.example/problems';

@Injectable()
export class ItemProjectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventPublisher,
  ) {}

  async project(dto: ItemProjectionDto, tokenCompanyCode: string | undefined): Promise<ItemProjectionResult> {
    // W-5. 회사 경계는 토큰을 신뢰한다. dual 모드(무토큰)는 dev 한정이라 클레임이 없을 수 있다.
    if (tokenCompanyCode && tokenCompanyCode !== dto.companyCode) {
      throw new ProblemException({
        type: `${PROBLEM_BASE}/forbidden-company`,
        title: 'Company boundary violation',
        status: 403,
        detail: `토큰 companyCode(${tokenCompanyCode})와 본문(${dto.companyCode})이 다릅니다`,
      });
    }

    return this.prisma.$transaction(async (tx) => {
      const existing = await this.findTarget(tx, dto);

      if (!existing) {
        return this.create(tx, dto);
      }

      // 다른 품목이 이미 같은 sourceRefId를 점유한 경우 — 코드 변경 등으로 자연키가 갈렸다.
      if (existing.sourceRefId && existing.sourceRefId !== dto.sourceRefId) {
        throw new ProblemException({
          type: `${PROBLEM_BASE}/source-conflict`,
          title: 'Source reference conflict',
          status: 422,
          detail: `itemCode ${existing.itemCode}는 이미 sourceRefId ${existing.sourceRefId}에 매핑돼 있습니다`,
        });
      }

      return this.applyOrSkip(tx, existing, dto);
    });
  }

  /** 1차 원천 상관키 → 2차 자연키(itemCode) 순으로 대상 품목을 찾는다(문서 23 §3.2-3). */
  private async findTarget(tx: Prisma.TransactionClient, dto: ItemProjectionDto): Promise<Item | null> {
    const bySource = await tx.item.findFirst({
      where: { sourceSystem: dto.sourceSystem, sourceRefId: dto.sourceRefId, deletedAt: null },
    });
    if (bySource) return bySource;
    // 수기로 먼저 등록된 품목을 흡수한다. 상관키는 아래 갱신 경로에서 채워진다.
    return tx.item.findFirst({ where: { itemCode: dto.productCode, deletedAt: null } });
  }

  private async create(tx: Prisma.TransactionClient, dto: ItemProjectionDto): Promise<ItemProjectionResult> {
    const item = await tx.item.create({
      data: {
        id: uuidv7(),
        itemCode: dto.productCode,
        itemName: dto.productName,
        itemNameEn: dto.productNameEn ?? null,
        itemType: dto.itemType,
        itemGroup: dto.itemGroup ?? null,
        baseUom: dto.baseUom,
        spec: dto.spec ?? null,
        revision: dto.revisionCode,
        drawingNo: dto.drawingNo ?? null,
        companyCode: dto.companyCode,
        plantCode: dto.plantCode ?? null,
        sourceSystem: dto.sourceSystem,
        sourceRefId: dto.sourceRefId,
        sourceRevision: dto.revisionCode,
      },
    });
    const eventId = await this.publish(tx, MDM_EVENT_TYPES.ITEM_CREATED, item);
    return this.result(item, true, 'CREATED', MDM_EVENT_TYPES.ITEM_CREATED, eventId);
  }

  private async applyOrSkip(
    tx: Prisma.TransactionClient,
    current: Item,
    dto: ItemProjectionDto,
  ): Promise<ItemProjectionResult> {
    // W-3 단조 검사. 이미 더 나중 개정이 반영돼 있으면 재처리를 무시한다.
    const applied = current.sourceRevision ?? current.revision;
    const order = this.compareRevision(dto.revisionCode, applied);
    if (order < 0) {
      return this.result(current, false, 'NOOP_STALE', null, null);
    }

    const next = {
      itemName: dto.productName,
      itemNameEn: dto.productNameEn ?? null,
      itemType: dto.itemType,
      itemGroup: dto.itemGroup ?? null,
      baseUom: dto.baseUom,
      spec: dto.spec ?? null,
      revision: dto.revisionCode,
      drawingNo: dto.drawingNo ?? null,
      plantCode: dto.plantCode ?? null,
      sourceSystem: dto.sourceSystem,
      sourceRefId: dto.sourceRefId,
      sourceRevision: dto.revisionCode,
    };

    if (order === 0 && !this.changed(current, next)) {
      return this.result(current, false, 'NOOP_SAME', null, null);
    }

    // 낙관적 잠금. 동시 투영 시 한쪽만 성공한다.
    const updated = await tx.item.updateMany({
      where: { id: current.id, version: current.version },
      data: { ...next, version: { increment: 1 }, updatedAt: new Date() },
    });
    if (updated.count !== 1) {
      throw new ProblemException({
        type: `${PROBLEM_BASE}/idempotency-conflict`,
        title: 'Optimistic lock conflict',
        status: 409,
        detail: '동시 투영으로 버전이 변경됐습니다. 재시도하십시오',
      });
    }

    const item = await tx.item.findUniqueOrThrow({ where: { id: current.id } });
    const eventId = await this.publish(tx, MDM_EVENT_TYPES.ITEM_UPDATED, item);
    return this.result(item, true, 'UPDATED', MDM_EVENT_TYPES.ITEM_UPDATED, eventId);
  }

  private changed(current: Item, next: Record<string, unknown>): boolean {
    const keys = Object.keys(next) as Array<keyof Item>;
    return keys.some((k) => (current[k] ?? null) !== ((next as Record<string, unknown>)[k as string] ?? null));
  }

  /**
   * 개정코드 비교. PLM 개정은 A→B→C 사전순이 관례지만 숫자 개정(1,2,10)도 허용한다.
   * 숫자면 수치로, 아니면 길이 우선 사전순으로 비교한다. 같으면 0, 요청이 과거면 음수.
   */
  private compareRevision(requested: string, applied: string | null): number {
    if (!applied) return 1;
    const a = requested.trim().toUpperCase();
    const b = applied.trim().toUpperCase();
    if (a === b) return 0;
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na === nb ? 0 : na > nb ? 1 : -1;
    if (a.length !== b.length) return a.length > b.length ? 1 : -1;
    return a > b ? 1 : -1;
  }

  /** W-4. 투영 결과 이벤트는 MDM만 발행한다. */
  private publish(tx: Prisma.TransactionClient, type: string, item: Item): Promise<string> {
    return this.events.enqueue<ItemPayload>(tx, type, this.toPayload(item));
  }

  private toPayload(i: Item): ItemPayload {
    return {
      id: i.id,
      itemCode: i.itemCode,
      itemName: i.itemName,
      itemNameEn: i.itemNameEn ?? undefined,
      itemType: i.itemType as ItemType,
      itemGroup: i.itemGroup ?? undefined,
      baseUom: i.baseUom,
      spec: i.spec ?? undefined,
      revision: i.revision,
      drawingNo: i.drawingNo ?? undefined,
      status: i.status as MasterStatus,
      companyCode: i.companyCode,
      plantCode: i.plantCode ?? undefined,
    };
  }

  private result(
    item: Item,
    applied: boolean,
    action: ProjectionAction,
    eventType: string | null,
    eventId: string | null,
  ): ItemProjectionResult {
    return {
      mdmItemId: item.id,
      itemCode: item.itemCode,
      revision: item.revision,
      applied,
      action,
      eventType,
      eventId,
    };
  }
}
