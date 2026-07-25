// 청구 API — /invoices.
import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { BillingService } from './billing.service';
import { IssueInvoiceDto } from './dto/issue-invoice.dto';

@Controller('invoices')
export class BillingController {
  constructor(private readonly service: BillingService) {}

  @Post()
  @HttpCode(201)
  issue(@Body() dto: IssueInvoiceDto) {
    return this.service.issueInvoice(dto.salesOrderId);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.service.get(id);
  }
}
