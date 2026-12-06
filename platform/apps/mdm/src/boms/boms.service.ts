// BOM 도메인 서비스 — 품목별 목록·버전 생성(DRAFT)·릴리스(ACTIVE + mdm.bom.released Event 발행).
import { Injectable, NotFoundException } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { MDM_EVENT_TYPES } from '@ax/event-schema';
import type { BomReleasedPayload } from '@ax/event-schema';
import type { Bom, BomLine } from '../../node_modules/.prisma-mdm/client';
import { PrismaService } from '../prisma/prisma.service';
import { EventPublisher } from '../common/event-publisher';
import { CreateBomDto } from './dto/create-bom.dto';

type BomWithLines = Bom & { lines: BomLine[] };

@Injectable()
export class BomsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventPublisher,
  ) {}

  async listByItem(itemId: string): Promise<BomWithLines[]> {
    await this.assertItem(itemId);
    return this.prisma.bom.findMany({
      where: { parentItemId: itemId, deletedAt: null },
      include: { lines: { orderBy: { sequence: 'asc' } } },
      orderBy: { version: 'asc' },
    });
  }

  async create(itemId: string, dto: CreateBomDto): Promise<BomWithLines> {
    const item = await this.assertItem(itemId);
    return this.prisma.bom.create({
      data: {
        id: uuidv7(),
        parentItemId: itemId,
        version: dto.version,
        effectiveFrom: new Date(dto.effectiveFrom),
        effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
        companyCode: item.companyCode,
        lines: {
          create: dto.lines.map((l) => ({
            id: uuidv7(),
            sequence: l.sequence,
            componentItemId: l.componentItemId,
            quantity: l.quantity,
            scrapRate: l.scrapRate ?? '0',
            note: l.note ?? null,
          })),
        },
      },
      include: { lines: { orderBy: { sequence: 'asc' } } },
    });
  }

  async release(id: string): Promise<BomWithLines> {
    const existing = await this.prisma.bom.findUnique({ where: { id }, include: { lines: true } });
    if (!existing || existing.deletedAt) {
      throw new NotFoundException('BOM을 찾을 수 없습니다');
    }
    return this.prisma.$transaction(async (tx) => {
      const bom = await tx.bom.update({
        where: { id },
        data: { status: 'ACTIVE', updatedAt: new Date() },
        include: {
          parentItem: { select: { itemCode: true } },
          lines: {
            include: { component: { select: { itemCode: true } } },
            orderBy: { sequence: 'asc' },
          },
        },
      });
      await this.events.enqueue<BomReleasedPayload>(tx, MDM_EVENT_TYPES.BOM_RELEASED, this.toPayload(bom));
      return bom;
    });
  }

  private async assertItem(itemId: string) {
    const item = await this.prisma.item.findUnique({ where: { id: itemId } });
    if (!item || item.deletedAt) {
      throw new NotFoundException('품목을 찾을 수 없습니다');
    }
    return item;
  }

  private toPayload(
    bom: Omit<BomWithLines, 'lines'> & {
      parentItem?: { itemCode: string };
      lines: Array<BomLine & { component?: { itemCode: string } }>;
    },
  ): BomReleasedPayload {
    return {
      id: bom.id,
      parentItemId: bom.parentItemId,
      ...(bom.parentItem?.itemCode ? { parentItemCode: bom.parentItem.itemCode } : {}),
      bomType: 'EBOM',
      version: bom.version,
      effectiveFrom: bom.effectiveFrom.toISOString().slice(0, 10),
      effectiveTo: bom.effectiveTo ? bom.effectiveTo.toISOString().slice(0, 10) : undefined,
      lines: bom.lines.map((l) => ({
        sequence: l.sequence,
        componentItemId: l.componentItemId,
        ...(l.component?.itemCode ? { componentItemCode: l.component.itemCode } : {}),
        quantity: l.quantity.toString(),
        scrapRate: l.scrapRate.toString(),
      })),
    } as BomReleasedPayload;
  }
}
