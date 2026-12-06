// PLM→MDM EBOM 위임 투영 서비스 — PLM 제품구조를 MDM EBOM으로 멱등 투영하고 mdm.bom.released.v1을 단일 발행한다(ADR-023·025).
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { MDM_EVENT_TYPES, type BomReleasedPayload } from '@ax/event-schema';
import { PrismaService } from '../prisma/prisma.service';
import { EventPublisher } from '../common/event-publisher';

export interface BomProjectionInput {
  sourceStructureId?: string;
  parentProductId?: string;
  parentItemCode?: string;
  version: string;
  effectiveFrom: string;
  effectiveTo?: string;
  companyCode: string;
  lines: Array<{
    sequence: number;
    componentProductId?: string;
    componentItemCode?: string;
    quantity: string | number;
    scrapRate?: string | number;
    note?: string;
  }>;
}

@Injectable()
export class BomProjectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventPublisher,
  ) {}

  async project(input: BomProjectionInput) {
    if (!input.version || !input.effectiveFrom || !input.companyCode) {
      throw new BadRequestException('version, effectiveFrom, companyCode는 필수입니다');
    }
    if (!input.parentProductId && !input.parentItemCode) {
      throw new BadRequestException('parentProductId 또는 parentItemCode 중 하나는 필수입니다');
    }

    return this.prisma.$transaction(async (tx) => {
      const parent = await tx.item.findFirst({
        where: {
          deletedAt: null,
          OR: [
            ...(input.parentProductId
              ? [{ sourceSystem: 'PLM', sourceRefId: input.parentProductId }]
              : []),
            ...(input.parentItemCode ? [{ itemCode: input.parentItemCode }] : []),
          ],
        },
      });
      if (!parent) {
        throw new NotFoundException(
          `상위 품목이 MDM에 투영되지 않았습니다 (${input.parentItemCode ?? input.parentProductId})`,
        );
      }

      const resolvedLines: Array<{
        sequence: number;
        componentItemId: string;
        componentItemCode: string;
        quantity: string;
        scrapRate: string;
        note: string | null;
      }> = [];

      for (const line of input.lines ?? []) {
        const comp = await tx.item.findFirst({
          where: {
            deletedAt: null,
            OR: [
              ...(line.componentProductId
                ? [{ sourceSystem: 'PLM', sourceRefId: line.componentProductId }]
                : []),
              ...(line.componentItemCode ? [{ itemCode: line.componentItemCode }] : []),
            ],
          },
        });
        if (!comp) {
          throw new NotFoundException(
            `하위 품목이 MDM에 투영되지 않았습니다 (${line.componentItemCode ?? line.componentProductId})`,
          );
        }
        resolvedLines.push({
          sequence: line.sequence,
          componentItemId: comp.id,
          componentItemCode: comp.itemCode,
          quantity: String(line.quantity),
          scrapRate: String(line.scrapRate ?? '0'),
          note: line.note ?? null,
        });
      }

      const existing = await tx.bom.findUnique({
        where: {
          parentItemId_bomType_version: {
            parentItemId: parent.id,
            bomType: 'EBOM',
            version: input.version,
          },
        },
      });

      const bom = existing
        ? await tx.bom.update({
            where: { id: existing.id },
            data: {
              effectiveFrom: new Date(input.effectiveFrom),
              effectiveTo: input.effectiveTo ? new Date(input.effectiveTo) : null,
              status: 'ACTIVE',
              updatedAt: new Date(),
              versionNo: { increment: 1 },
            },
          })
        : await tx.bom.create({
            data: {
              id: uuidv7(),
              parentItemId: parent.id,
              bomType: 'EBOM',
              version: input.version,
              effectiveFrom: new Date(input.effectiveFrom),
              effectiveTo: input.effectiveTo ? new Date(input.effectiveTo) : null,
              status: 'ACTIVE',
              companyCode: input.companyCode,
            },
          });

      await tx.bomLine.deleteMany({ where: { bomId: bom.id } });
      if (resolvedLines.length > 0) {
        await tx.bomLine.createMany({
          data: resolvedLines.map((l) => ({
            id: uuidv7(),
            bomId: bom.id,
            sequence: l.sequence,
            componentItemId: l.componentItemId,
            quantity: l.quantity,
            scrapRate: l.scrapRate,
            note: l.note,
          })),
        });
      }

      const payload: BomReleasedPayload = {
        id: bom.id,
        parentItemId: parent.id,
        parentItemCode: parent.itemCode,
        bomType: 'EBOM',
        version: bom.version,
        effectiveFrom: bom.effectiveFrom.toISOString().slice(0, 10),
        effectiveTo: bom.effectiveTo ? bom.effectiveTo.toISOString().slice(0, 10) : undefined,
        lines: resolvedLines.map((l) => ({
          sequence: l.sequence,
          componentItemId: l.componentItemId,
          componentItemCode: l.componentItemCode,
          quantity: l.quantity,
          scrapRate: l.scrapRate,
        })),
      };

      await this.events.enqueue<BomReleasedPayload>(tx, MDM_EVENT_TYPES.BOM_RELEASED, payload);

      return {
        applied: true,
        mdmBomId: bom.id,
        parentItemId: parent.id,
        parentItemCode: parent.itemCode,
        version: bom.version,
        lineCount: resolvedLines.length,
      };
    });
  }
}
