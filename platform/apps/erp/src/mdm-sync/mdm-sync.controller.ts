// ERP 내부 MDM 이벤트 수신 컨트롤러 — MDM Fan-Out Relay 전용 엔드포인트를 제공한다(ADR-025).
import { Body, Controller, Headers, HttpCode, Post, UnauthorizedException } from '@nestjs/common';
import type {
  DomainEventEnvelope,
  ErpHandoffRequestedPayload,
  ItemPayload,
  PartnerPayload,
  WarehouseSyncedPayload,
} from '@ax/event-schema';
import { Public } from '../auth/public.decorator';
import { MdmSyncConsumer } from './mdm-sync.consumer';

@Public()
@Controller('internal/events')
export class MdmSyncController {
  private readonly expectedSecret = process.env.INTERNAL_EVENT_SECRET?.trim() || '';

  constructor(private readonly consumer: MdmSyncConsumer) {}

  @Post('mdm-item-upserted')
  @HttpCode(200)
  itemUpserted(
    @Headers('x-internal-event-secret') secret: string | undefined,
    @Body() envelope: DomainEventEnvelope<ItemPayload>,
  ) {
    this.verifySecret(secret);
    return this.consumer.handleItemUpserted(envelope);
  }

  @Post('mdm-item-deactivated')
  @HttpCode(200)
  itemDeactivated(
    @Headers('x-internal-event-secret') secret: string | undefined,
    @Body() envelope: DomainEventEnvelope<Pick<ItemPayload, 'id' | 'itemCode' | 'status'>>,
  ) {
    this.verifySecret(secret);
    return this.consumer.handleItemDeactivated(envelope);
  }

  @Post('mdm-partner-upserted')
  @HttpCode(200)
  partnerUpserted(
    @Headers('x-internal-event-secret') secret: string | undefined,
    @Body() envelope: DomainEventEnvelope<PartnerPayload>,
  ) {
    this.verifySecret(secret);
    return this.consumer.handlePartnerUpserted(envelope);
  }

  @Post('wms-warehouse-synced')
  @HttpCode(200)
  warehouseSynced(
    @Headers('x-internal-event-secret') secret: string | undefined,
    @Body() envelope: DomainEventEnvelope<WarehouseSyncedPayload>,
  ) {
    this.verifySecret(secret);
    return this.consumer.handleWarehouseSynced(envelope);
  }

  @Post('crm-erp-handoff-requested')
  @HttpCode(202)
  crmHandoffRequested(
    @Headers('x-internal-event-secret') secret: string | undefined,
    @Body() envelope: DomainEventEnvelope<ErpHandoffRequestedPayload & { correlationId?: string }>,
  ) {
    this.verifySecret(secret);
    return this.consumer.handleCrmHandoffRequested(envelope);
  }

  private verifySecret(provided: string | undefined): void {
    if (this.expectedSecret && provided !== this.expectedSecret) {
      throw new UnauthorizedException('유효하지 않은 X-Internal-Event-Secret 헤더입니다');
    }
  }
}
