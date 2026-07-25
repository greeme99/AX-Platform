// 고객 API — /customers.
import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CustomersService } from './customers.service';
import { CreateCustomerDto } from './dto/create-customer.dto';

@Controller('customers')
export class CustomersController {
  constructor(private readonly service: CustomersService) {}

  @Get()
  list(@Query('q') q?: string, @Query('page') page = '1', @Query('size') size = '50') {
    return this.service.list({ q, page: Number(page), size: Number(size) });
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.service.get(id);
  }

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateCustomerDto) {
    return this.service.create(dto);
  }
}
