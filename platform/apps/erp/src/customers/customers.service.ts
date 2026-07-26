// 고객 도메인 서비스 — ERP 소유 고객 마스터(신용·등급). 기본 식별은 MDM 거래처 참조(ADR-007).
import { Injectable, NotFoundException } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import type { Customer } from '../../node_modules/.prisma-erp/client';
import { PrismaService } from '../prisma/prisma.service';
import { CodeNumberingService } from '../common/code-numbering.service';
import { CreateCustomerDto } from './dto/create-customer.dto';

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: CodeNumberingService,
  ) {}

  async list(params: { q?: string; page: number; size: number }) {
    const where = params.q
      ? { OR: [{ customerCode: { contains: params.q } }, { customerName: { contains: params.q } }] }
      : {};
    const [items, total] = await Promise.all([
      this.prisma.customer.findMany({ where, skip: (params.page - 1) * params.size, take: params.size, orderBy: { customerCode: 'asc' } }),
      this.prisma.customer.count({ where }),
    ]);
    return { items, page: params.page, size: params.size, total };
  }

  async get(id: string): Promise<Customer> {
    const customer = await this.prisma.customer.findUnique({ where: { id } });
    if (!customer) {
      throw new NotFoundException('고객을 찾을 수 없습니다');
    }
    return customer;
  }

  async create(dto: CreateCustomerDto): Promise<Customer> {
    const customerCode = dto.customerCode ?? (await this.codes.next('CUSTOMER'));
    return this.prisma.customer.create({
      data: {
        id: uuidv7(),
        customerCode,
        customerName: dto.customerName,
        mdmPartnerId: dto.mdmPartnerId ?? null,
        countryCode: dto.countryCode ?? 'KR',
        currency: dto.currency ?? 'KRW',
        paymentTerm: dto.paymentTerm ?? null,
        creditLimit: dto.creditLimit ?? '0',
        grade: dto.grade ?? null,
        companyCode: dto.companyCode,
      },
    });
  }
}
