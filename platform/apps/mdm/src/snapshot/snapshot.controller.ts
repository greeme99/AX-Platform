// MDM Pull 부트스트랩 스냅샷 API — 소비 모듈 초기 기동·장애 복구 시 품목·거래처·BOM 일괄 조회를 제공한다(ADR-025 S-4).
import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Controller('mdm')
export class SnapshotController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('snapshot')
  async snapshot(
    @Query('companyCode') companyCode?: string,
    @Query('since') since?: string,
  ) {
    let sinceDate: Date | undefined;
    if (since) {
      sinceDate = new Date(since);
      if (Number.isNaN(sinceDate.getTime())) {
        throw new BadRequestException('since 파라미터는 유효한 ISO-8601 시각이어야 합니다');
      }
    }

    const companyFilter = companyCode?.trim() ? { companyCode: companyCode.trim() } : {};
    const timeFilter = sinceDate
      ? { OR: [{ updatedAt: { gte: sinceDate } }, { createdAt: { gte: sinceDate } }] }
      : {};

    const [companies, plants, uoms, codeValues, items, partners, boms] = await Promise.all([
      this.prisma.company.findMany({ where: companyFilter, orderBy: { companyCode: 'asc' } }),
      this.prisma.plant.findMany({ where: companyFilter, orderBy: [{ companyCode: 'asc' }, { plantCode: 'asc' }] }),
      this.prisma.uom.findMany({ orderBy: { code: 'asc' } }),
      this.prisma.codeValue.findMany({ orderBy: [{ codeType: 'asc' }, { sortOrder: 'asc' }, { code: 'asc' }] }),
      this.prisma.item.findMany({
        where: { deletedAt: null, ...companyFilter, ...timeFilter },
        orderBy: { itemCode: 'asc' },
      }),
      this.prisma.partner.findMany({
        where: { deletedAt: null, ...companyFilter, ...timeFilter },
        include: { roles: true },
        orderBy: { partnerCode: 'asc' },
      }),
      this.prisma.bom.findMany({
        where: { deletedAt: null, ...companyFilter, ...timeFilter },
        include: {
          parentItem: { select: { id: true, itemCode: true } },
          lines: {
            include: { component: { select: { id: true, itemCode: true } } },
            orderBy: { sequence: 'asc' },
          },
        },
        orderBy: [{ parentItemId: 'asc' }, { version: 'asc' }],
      }),
    ]);

    return {
      companyCode: companyCode?.trim() ?? 'ALL',
      since: sinceDate?.toISOString() ?? null,
      generatedAt: new Date().toISOString(),
      counts: { companies: companies.length, plants: plants.length, items: items.length, partners: partners.length, boms: boms.length },
      companies,
      plants,
      uoms,
      codeValues,
      items,
      partners,
      boms: boms.map((b) => ({
        id: b.id,
        parentItemId: b.parentItemId,
        parentItemCode: b.parentItem.itemCode,
        bomType: b.bomType,
        version: b.version,
        effectiveFrom: b.effectiveFrom,
        effectiveTo: b.effectiveTo,
        status: b.status,
        companyCode: b.companyCode,
        lines: b.lines.map((l) => ({
          sequence: l.sequence,
          componentItemId: l.componentItemId,
          componentItemCode: l.component.itemCode,
          quantity: l.quantity.toString(),
          scrapRate: l.scrapRate.toString(),
          note: l.note,
        })),
      })),
    };
  }
}
