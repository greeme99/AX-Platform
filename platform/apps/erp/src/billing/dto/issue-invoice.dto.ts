// Invoice 발행 요청 — 대상 수주.
import { IsUUID } from 'class-validator';

export class IssueInvoiceDto {
  @IsUUID() salesOrderId!: string;
}
