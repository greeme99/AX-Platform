// 수주 API — /sales-orders.
import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { SalesOrdersService } from './sales-orders.service';
import { CreateSalesOrderDto } from './dto/create-sales-order.dto';
import { ConfirmSalesOrderDto } from './dto/confirm-sales-order.dto';

@Controller('sales-orders')
export class SalesOrdersController {
  constructor(private readonly service: SalesOrdersService) {}

  @Get()
  list(@Query('status') status?: string, @Query('page') page = '1', @Query('size') size = '50') {
    return this.service.list({ status, page: Number(page), size: Number(size) });
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.service.get(id);
  }

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateSalesOrderDto) {
    return this.service.create(dto);
  }

  @Post(':id/confirm')
  confirm(@Param('id') id: string, @Body() dto: ConfirmSalesOrderDto) {
    return this.service.confirm(id, dto);
  }

  @Post(':id/cancel')
  cancel(@Param('id') id: string) {
    return this.service.cancel(id);
  }
}
