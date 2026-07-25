// BOM API — OpenAPI /items/{id}/boms, /boms/{id}/release.
import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { BomsService } from './boms.service';
import { CreateBomDto } from './dto/create-bom.dto';

@Controller()
export class BomsController {
  constructor(private readonly service: BomsService) {}

  @Get('items/:id/boms')
  listByItem(@Param('id') id: string) {
    return this.service.listByItem(id);
  }

  @Post('items/:id/boms')
  @HttpCode(201)
  create(@Param('id') id: string, @Body() dto: CreateBomDto) {
    return this.service.create(id, dto);
  }

  @Post('boms/:id/release')
  release(@Param('id') id: string) {
    return this.service.release(id);
  }
}
