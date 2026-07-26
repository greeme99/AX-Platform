// 품목 도메인 서비스 — 생성(채번·DRAFT)·조회·목록·수정 및 mdm.item Event 발행.
import { Injectable, NotFoundException } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { MDM_EVENT_TYPES } from '@ax/event-schema';
import type { ItemPayload, ItemType, MasterStatus } from '@ax/event-schema';
import type { Item } from '../../node_modules/.prisma-mdm/client';
import { PrismaService } from '../prisma/prisma.service';
import { CodeNumberingService } from '../common/code-numbering.service';
import { EventPublisher } from '../common/event-publisher';
import { ITEM_TYPE_PREFIX } from '../common/enums';
import { CreateItemDto } from './dto/create-item.dto';
import { UpdateItemDto } from './dto/update-item.dto';
import { ListItemsQuery } from './dto/list-items.query';

@Injectable()
export class ItemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: CodeNumberingService,
    private readonly events: EventPublisher,
  ) {}

  async list(q: ListItemsQuery): Promise<{ items: Item[]; page: number; size: number; total: number }> {
    const where = {
      deletedAt: null,
      ...(q.itemType ? { itemType: q.itemType } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.q ? { OR: [{ itemCode: { contains: q.q } }, { itemName: { contains: q.q } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.item.findMany({ where, skip: (q.page - 1) * q.size, take: q.size, orderBy: { itemCode: 'asc' } }),
      this.prisma.item.count({ where }),
    ]);
    return { items, page: q.page, size: q.size, total };
  }

  async get(id: string): Promise<Item> {
    const item = await this.prisma.item.findUnique({ where: { id } });
    if (!item || item.deletedAt) {
      throw new NotFoundException('품목을 찾을 수 없습니다');
    }
    return item;
  }

  async create(dto: CreateItemDto): Promise<Item> {
    const itemCode = dto.itemCode ?? (await this.codes.next('ITEM', ITEM_TYPE_PREFIX[dto.itemType]));
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.item.create({
        data: {
          id: uuidv7(),
          itemCode,
          itemName: dto.itemName,
          itemNameEn: dto.itemNameEn ?? null,
          itemType: dto.itemType,
          itemGroup: dto.itemGroup ?? null,
          baseUom: dto.baseUom,
          spec: dto.spec ?? null,
          drawingNo: dto.drawingNo ?? null,
          companyCode: dto.companyCode,
          plantCode: dto.plantCode ?? null,
        },
      });
      await this.events.enqueue<ItemPayload>(tx, MDM_EVENT_TYPES.ITEM_CREATED, this.toPayload(item));
      return item;
    });
  }

  async update(id: string, dto: UpdateItemDto): Promise<Item> {
    await this.get(id);
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.item.update({
        where: { id },
        data: { ...dto, updatedAt: new Date() },
      });
      const deactivated = dto.status === 'INACTIVE' || dto.status === 'OBSOLETE';
      const type = deactivated ? MDM_EVENT_TYPES.ITEM_DEACTIVATED : MDM_EVENT_TYPES.ITEM_UPDATED;
      await this.events.enqueue<ItemPayload>(tx, type, this.toPayload(item));
      return item;
    });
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
}
