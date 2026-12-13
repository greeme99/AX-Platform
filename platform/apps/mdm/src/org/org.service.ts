// 조직 마스터(회사·사업장) 서비스 — SSOT=MDM. 쓰기 시 com.ax.mdm.org.updated.v1을 Outbox에 원자 적재한다.
import { Injectable, NotFoundException } from '@nestjs/common';
import { MDM_EVENT_TYPES } from '@ax/event-schema';
import type { MasterStatus, OrgPayload } from '@ax/event-schema';
import { PrismaService } from '../prisma/prisma.service';
import { EventPublisher } from '../common/event-publisher';
import { UpsertCompanyDto, UpsertPlantDto } from './dto/upsert-org.dto';

@Injectable()
export class OrgService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventPublisher,
  ) {}

  listCompanies() {
    return this.prisma.company.findMany({ include: { plants: true }, orderBy: { companyCode: 'asc' } });
  }

  listPlants(companyCode: string) {
    return this.prisma.plant.findMany({ where: { companyCode }, orderBy: { plantCode: 'asc' } });
  }

  async upsertCompany(companyCode: string, dto: UpsertCompanyDto) {
    return this.prisma.$transaction(async (tx) => {
      const company = await tx.company.upsert({
        where: { companyCode },
        create: { companyCode, companyName: dto.companyName, countryCode: dto.countryCode ?? 'KR', currency: dto.currency ?? 'KRW', status: dto.status ?? 'ACTIVE' },
        update: { ...dto, updatedAt: new Date(), version: { increment: 1 } },
      });
      await this.events.enqueue<OrgPayload>(tx, MDM_EVENT_TYPES.ORG_UPDATED, {
        entity: 'COMPANY',
        companyCode: company.companyCode,
        name: company.companyName,
        countryCode: company.countryCode,
        currency: company.currency,
        status: company.status as MasterStatus,
        version: company.version,
      });
      return company;
    });
  }

  async upsertPlant(companyCode: string, plantCode: string, dto: UpsertPlantDto) {
    const company = await this.prisma.company.findUnique({ where: { companyCode } });
    if (!company) throw new NotFoundException(`회사코드를 찾을 수 없습니다: ${companyCode}`);
    return this.prisma.$transaction(async (tx) => {
      const plant = await tx.plant.upsert({
        where: { companyCode_plantCode: { companyCode, plantCode } },
        create: { companyCode, plantCode, plantName: dto.plantName, status: dto.status ?? 'ACTIVE' },
        update: { ...dto, updatedAt: new Date(), version: { increment: 1 } },
      });
      await this.events.enqueue<OrgPayload>(tx, MDM_EVENT_TYPES.ORG_UPDATED, {
        entity: 'PLANT',
        companyCode: plant.companyCode,
        plantCode: plant.plantCode,
        name: plant.plantName,
        status: plant.status as MasterStatus,
        version: plant.version,
      });
      return plant;
    });
  }
}
