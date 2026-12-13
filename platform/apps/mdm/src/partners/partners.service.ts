// 거래처 도메인 서비스 — 생성(채번·중복검출·역할)·조회·목록·수정 및 mdm.partner Event 발행.
import { Injectable, NotFoundException } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import { MDM_EVENT_TYPES } from '@ax/event-schema';
import type { PartnerPayload, PartnerRole as PayloadRole, MasterStatus } from '@ax/event-schema';
import type { Partner, PartnerRole } from '../../node_modules/.prisma-mdm/client';
import { PrismaService } from '../prisma/prisma.service';
import { CodeNumberingService } from '../common/code-numbering.service';
import { EventPublisher } from '../common/event-publisher';
import { ProblemException } from '../common/problem';
import { CreatePartnerDto } from './dto/create-partner.dto';
import { UpdatePartnerDto } from './dto/update-partner.dto';

type PartnerWithRoles = Partner & { roles: PartnerRole[] };

@Injectable()
export class PartnersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: CodeNumberingService,
    private readonly events: EventPublisher,
  ) {}

  async list(params: { role?: string; status?: string; q?: string; page: number; size: number }) {
    const where = {
      deletedAt: null,
      ...(params.status ? { status: params.status } : {}),
      ...(params.role ? { roles: { some: { role: params.role, isActive: true } } } : {}),
      ...(params.q ? { OR: [{ partnerCode: { contains: params.q } }, { partnerName: { contains: params.q } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.partner.findMany({
        where,
        include: { roles: true },
        skip: (params.page - 1) * params.size,
        take: params.size,
        orderBy: { partnerCode: 'asc' },
      }),
      this.prisma.partner.count({ where }),
    ]);
    return { items, page: params.page, size: params.size, total };
  }

  async get(id: string): Promise<PartnerWithRoles> {
    const partner = await this.prisma.partner.findUnique({ where: { id }, include: { roles: true } });
    if (!partner || partner.deletedAt) {
      throw new NotFoundException('거래처를 찾을 수 없습니다');
    }
    return partner;
  }

  async create(dto: CreatePartnerDto): Promise<PartnerWithRoles> {
    if (dto.bizRegNo) {
      const dup = await this.prisma.partner.findFirst({ where: { bizRegNo: dto.bizRegNo, deletedAt: null } });
      if (dup) {
        throw new ProblemException({ status: 409, title: 'Duplicate biz_reg_no', detail: `사업자등록번호 중복: ${dto.bizRegNo}` });
      }
    }
    const partnerCode = dto.partnerCode ?? (await this.codes.next('PARTNER'));
    return this.prisma.$transaction(async (tx) => {
      const partner = await tx.partner.create({
        data: {
          id: uuidv7(),
          partnerCode,
          partnerName: dto.partnerName,
          bizRegNo: dto.bizRegNo ?? null,
          countryCode: dto.countryCode ?? 'KR',
          contact: dto.contact ?? null,
          companyCode: dto.companyCode,
          roles: {
            create: dto.roles.map((r) => ({
              id: uuidv7(),
              role: r.role,
              paymentTerm: r.paymentTerm ?? null,
              currency: r.currency ?? null,
              isActive: r.isActive,
            })),
          },
        },
        include: { roles: true },
      });
      await this.events.enqueue<PartnerPayload>(tx, MDM_EVENT_TYPES.PARTNER_CREATED, this.toPayload(partner));
      return partner;
    });
  }

  async update(id: string, dto: UpdatePartnerDto): Promise<PartnerWithRoles> {
    await this.get(id);
    const { roles, ...rest } = dto;
    return this.prisma.$transaction(async (tx) => {
      const partner = await tx.partner.update({
        where: { id },
        data: {
          ...rest,
          updatedAt: new Date(),
          version: { increment: 1 },
          ...(roles
            ? {
                roles: {
                  deleteMany: {},
                  create: roles.map((r) => ({
                    id: uuidv7(),
                    role: r.role,
                    paymentTerm: r.paymentTerm ?? null,
                    currency: r.currency ?? null,
                    isActive: r.isActive,
                  })),
                },
              }
            : {}),
        },
        include: { roles: true },
      });
      await this.events.enqueue<PartnerPayload>(tx, MDM_EVENT_TYPES.PARTNER_UPDATED, this.toPayload(partner));
      return partner;
    });
  }

  private toPayload(p: PartnerWithRoles): PartnerPayload {
    return {
      id: p.id,
      partnerCode: p.partnerCode,
      partnerName: p.partnerName,
      bizRegNo: p.bizRegNo ?? undefined,
      countryCode: p.countryCode,
      contact: p.contact ?? undefined,
      status: p.status as MasterStatus,
      companyCode: p.companyCode,
      version: p.version,
      roles: p.roles.map((r) => ({
        role: r.role as PayloadRole,
        paymentTerm: r.paymentTerm ?? undefined,
        currency: r.currency ?? undefined,
        isActive: r.isActive,
      })),
    };
  }
}
