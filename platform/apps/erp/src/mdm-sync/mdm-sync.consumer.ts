// ERP MDM 기준정보 소비자 — 품목 Projection·고객 Upsert 및 erp.customer.updated.v1 연쇄 발행을 처리한다(ADR-025).
import { BadRequestException, Injectable } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import {
  ERP_EVENT_TYPES,
  type CrmHandoffCompletedPayload,
  type CustomerUpdatedPayload,
  type DomainEventEnvelope,
  type ErpHandoffRequestedPayload,
  type ItemPayload,
  type PartnerPayload,
  type WarehouseSyncedPayload,
} from '@ax/event-schema';
import { PrismaService } from '../prisma/prisma.service';
import { EventPublisher } from '../common/event-publisher';

export interface SyncResult {
  applied: boolean;
  reason?: 'DUPLICATE_EVENT' | 'NOOP_STALE' | 'NOT_CUSTOMER_ROLE';
  entityId?: string;
}

@Injectable()
export class MdmSyncConsumer {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventPublisher,
  ) {}

  async handleItemUpserted(envelope: DomainEventEnvelope<ItemPayload>): Promise<SyncResult> {
    this.assertEnvelope(envelope);
    const data = envelope.data;
    if (!data?.id || !data.itemCode || !data.itemName || !data.companyCode) {
      throw new BadRequestException('item payload 필수 필드(id, itemCode, itemName, companyCode)가 누락되었습니다');
    }
    const eventTime = this.parseEventTime(envelope.time);

    return this.prisma.$transaction(async (tx) => {
      if (await tx.inboxEvent.findUnique({ where: { eventId: envelope.id } })) {
        return { applied: false, reason: 'DUPLICATE_EVENT' };
      }

      const existing = await tx.itemReference.findUnique({ where: { itemId: data.id } });
      if (existing && existing.sourceUpdatedAt > eventTime) {
        await tx.inboxEvent.create({ data: { eventId: envelope.id, type: envelope.type } });
        return { applied: false, reason: 'NOOP_STALE', entityId: existing.itemId };
      }

      await tx.itemReference.upsert({
        where: { itemId: data.id },
        create: {
          itemId: data.id,
          itemCode: data.itemCode,
          itemName: data.itemName,
          itemType: data.itemType ?? 'PRODUCT',
          baseUom: data.baseUom ?? 'EA',
          revision: data.revision ?? 'A',
          status: data.status ?? 'ACTIVE',
          companyCode: data.companyCode,
          sourceUpdatedAt: eventTime,
        },
        update: {
          itemCode: data.itemCode,
          itemName: data.itemName,
          itemType: data.itemType ?? 'PRODUCT',
          baseUom: data.baseUom ?? 'EA',
          revision: data.revision ?? 'A',
          status: data.status ?? 'ACTIVE',
          companyCode: data.companyCode,
          sourceUpdatedAt: eventTime,
        },
      });

      await tx.inboxEvent.create({ data: { eventId: envelope.id, type: envelope.type } });
      return { applied: true, entityId: data.id };
    });
  }

  async handleItemDeactivated(
    envelope: DomainEventEnvelope<Pick<ItemPayload, 'id' | 'itemCode' | 'status'>>,
  ): Promise<SyncResult> {
    this.assertEnvelope(envelope);
    const data = envelope.data;
    if (!data?.id) {
      throw new BadRequestException('item deactivated payload 필수 필드(id)가 누락되었습니다');
    }
    const eventTime = this.parseEventTime(envelope.time);

    return this.prisma.$transaction(async (tx) => {
      if (await tx.inboxEvent.findUnique({ where: { eventId: envelope.id } })) {
        return { applied: false, reason: 'DUPLICATE_EVENT' };
      }

      await tx.itemReference.updateMany({
        where: { itemId: data.id, sourceUpdatedAt: { lte: eventTime } },
        data: { status: data.status ?? 'INACTIVE', sourceUpdatedAt: eventTime },
      });

      await tx.inboxEvent.create({ data: { eventId: envelope.id, type: envelope.type } });
      return { applied: true, entityId: data.id };
    });
  }

  async handlePartnerUpserted(envelope: DomainEventEnvelope<PartnerPayload>): Promise<SyncResult> {
    this.assertEnvelope(envelope);
    const data = envelope.data;
    if (!data?.id || !data.partnerCode || !data.partnerName || !data.companyCode) {
      throw new BadRequestException('partner payload 필수 필드(id, partnerCode, partnerName, companyCode)가 누락되었습니다');
    }
    const eventTime = this.parseEventTime(envelope.time);
    const customerRole = (data.roles ?? []).find((r) => r.role === 'CUSTOMER');

    return this.prisma.$transaction(async (tx) => {
      if (await tx.inboxEvent.findUnique({ where: { eventId: envelope.id } })) {
        return { applied: false, reason: 'DUPLICATE_EVENT' };
      }

      const existing = await tx.customer.findFirst({
        where: { OR: [{ mdmPartnerId: data.id }, { customerCode: data.partnerCode }] },
      });

      if (!customerRole && !existing) {
        await tx.inboxEvent.create({ data: { eventId: envelope.id, type: envelope.type } });
        return { applied: false, reason: 'NOT_CUSTOMER_ROLE' };
      }

      if (existing?.updatedAt && existing.updatedAt > eventTime) {
        await tx.inboxEvent.create({ data: { eventId: envelope.id, type: envelope.type } });
        return { applied: false, reason: 'NOOP_STALE', entityId: existing.id };
      }

      const effectiveStatus = customerRole && !customerRole.isActive ? 'INACTIVE' : data.status;
      const saved = existing
        ? await tx.customer.update({
            where: { id: existing.id },
            data: {
              customerCode: data.partnerCode,
              customerName: data.partnerName,
              mdmPartnerId: data.id,
              countryCode: data.countryCode ?? existing.countryCode,
              currency: customerRole?.currency ?? existing.currency,
              paymentTerm: customerRole?.paymentTerm ?? existing.paymentTerm,
              status: effectiveStatus,
              companyCode: data.companyCode,
              updatedAt: eventTime,
            },
          })
        : await tx.customer.create({
            data: {
              id: data.id, // 전사 고객 ID 통일: ERP 고객 ID = MDM 거래처 ID
              customerCode: data.partnerCode,
              customerName: data.partnerName,
              mdmPartnerId: data.id,
              countryCode: data.countryCode ?? 'KR',
              currency: customerRole?.currency ?? 'KRW',
              paymentTerm: customerRole?.paymentTerm ?? null,
              creditLimit: '0',
              status: effectiveStatus,
              companyCode: data.companyCode,
              updatedAt: eventTime,
            },
          });

      const payload: CustomerUpdatedPayload = {
        id: saved.id,
        erpCustomerId: saved.id,
        customerCode: saved.customerCode,
        customerName: saved.customerName,
        companyCode: saved.companyCode,
        currency: saved.currency,
        creditLimit: saved.creditLimit.toString(),
        status: saved.status,
        version: Math.floor(eventTime.getTime() / 1000),
        updatedAt: eventTime.toISOString(),
      };
      await this.events.enqueue(tx, ERP_EVENT_TYPES.CUSTOMER_UPDATED, payload);
      await tx.inboxEvent.create({ data: { eventId: envelope.id, type: envelope.type } });

      return { applied: true, entityId: saved.id };
    });
  }

  async handleWarehouseSynced(envelope: DomainEventEnvelope<WarehouseSyncedPayload>): Promise<SyncResult> {
    this.assertEnvelope(envelope);
    const data = envelope.data;
    if (!data?.id || !data.warehouseCode || !data.warehouseName || !data.companyCode) {
      throw new BadRequestException('warehouse payload 필수 필드(id, warehouseCode, warehouseName, companyCode)가 누락되었습니다');
    }
    const eventTime = this.parseEventTime(envelope.time);

    return this.prisma.$transaction(async (tx) => {
      if (await tx.inboxEvent.findUnique({ where: { eventId: envelope.id } })) {
        return { applied: false, reason: 'DUPLICATE_EVENT' };
      }

      const existing = await tx.warehouseReference.findUnique({
        where: { companyCode_warehouseCode: { companyCode: data.companyCode, warehouseCode: data.warehouseCode } },
      });
      if (existing && existing.sourceUpdatedAt > eventTime) {
        await tx.inboxEvent.create({ data: { eventId: envelope.id, type: envelope.type } });
        return { applied: false, reason: 'NOOP_STALE', entityId: existing.warehouseId };
      }

      await tx.warehouseReference.upsert({
        where: { companyCode_warehouseCode: { companyCode: data.companyCode, warehouseCode: data.warehouseCode } },
        create: {
          warehouseId: data.id,
          companyCode: data.companyCode,
          warehouseCode: data.warehouseCode,
          warehouseName: data.warehouseName,
          status: data.status ?? 'ACTIVE',
          sourceUpdatedAt: eventTime,
        },
        update: {
          warehouseName: data.warehouseName,
          status: data.status ?? 'ACTIVE',
          sourceUpdatedAt: eventTime,
        },
      });

      await tx.inboxEvent.create({ data: { eventId: envelope.id, type: envelope.type } });
      return { applied: true, entityId: data.id };
    });
  }

  async handleCrmHandoffRequested(
    envelope: DomainEventEnvelope<ErpHandoffRequestedPayload & { correlationId?: string }>,
  ): Promise<SyncResult & { status?: 'ACCEPTED' | 'REJECTED'; correlationId?: string }> {
    this.assertEnvelope(envelope);
    const data = envelope.data;
    const customerId = data?.erpCustomerId ?? data?.customerRef;
    if (!data?.handoffId || !data?.opportunityId || !customerId || !data?.companyCode) {
      throw new BadRequestException(
        'CRM handoff payload 필수 필드(handoffId, opportunityId, erpCustomerId, companyCode)가 누락되었습니다',
      );
    }
    const correlationId = data.correlationId ?? data.handoffId;

    return this.prisma.$transaction(async (tx) => {
      if (await tx.inboxEvent.findUnique({ where: { eventId: envelope.id } })) {
        return { applied: false, reason: 'DUPLICATE_EVENT', correlationId };
      }

      const customer = await tx.customer.findFirst({
        where: { id: customerId, companyCode: data.companyCode },
      });

      const nowIso = new Date().toISOString();
      if (!customer || customer.status !== 'ACTIVE') {
        const rejected: CrmHandoffCompletedPayload = {
          handoffId: data.handoffId,
          correlationId,
          opportunityId: data.opportunityId,
          companyCode: data.companyCode,
          status: 'REJECTED',
          result: 'REJECTED',
          reason: !customer ? 'ERP customer not found' : `ERP customer status is ${customer.status}`,
          completedAt: nowIso,
        };
        await this.events.enqueue(tx, ERP_EVENT_TYPES.CRM_HANDOFF_COMPLETED, rejected);
        await tx.inboxEvent.create({ data: { eventId: envelope.id, type: envelope.type } });
        return { applied: true, status: 'REJECTED', correlationId };
      }

      const orderNo = `SO-CRM-${data.handoffId.replace(/-/g, '').slice(0, 10).toUpperCase()}`;
      const customerPoNo = `CRM-${data.handoffId.slice(0, 12)}`;
      const existingOrder = await tx.salesOrder.findUnique({ where: { orderNo } });
      const savedOrder =
        existingOrder ??
        (await tx.salesOrder.create({
          data: {
            id: uuidv7(),
            orderNo,
            customerId: customer.id,
            customerPoNo,
            companyCode: data.companyCode,
            currency: customer.currency,
            status: 'DRAFT',
            updatedAt: new Date(),
          },
        }));

      const accepted: CrmHandoffCompletedPayload = {
        handoffId: data.handoffId,
        correlationId,
        opportunityId: data.opportunityId,
        companyCode: data.companyCode,
        salesOrderId: savedOrder.id,
        externalId: savedOrder.id,
        status: 'ACCEPTED',
        result: 'CONVERTED',
        completedAt: nowIso,
      };
      await this.events.enqueue(tx, ERP_EVENT_TYPES.CRM_HANDOFF_COMPLETED, accepted);
      await tx.inboxEvent.create({ data: { eventId: envelope.id, type: envelope.type } });
      return { applied: true, status: 'ACCEPTED', entityId: savedOrder.id, correlationId };
    });
  }

  private assertEnvelope(envelope: DomainEventEnvelope<unknown>): void {
    if (!envelope?.id || !envelope?.type) {
      throw new BadRequestException('CloudEvents envelope 필수 필드(id, type)가 누락되었습니다');
    }
  }

  private parseEventTime(raw: string | undefined): Date {
    const parsed = raw ? new Date(raw) : new Date();
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  }
}
