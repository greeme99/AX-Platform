// 수주 모듈.
import { Module } from '@nestjs/common';
import { OrderPromiseModule } from '../order-promise/order-promise.module';
import { SalesOrdersController } from './sales-orders.controller';
import { SalesOrdersService } from './sales-orders.service';

@Module({
  imports: [OrderPromiseModule],
  controllers: [SalesOrdersController],
  providers: [SalesOrdersService],
  exports: [SalesOrdersService],
})
export class SalesOrdersModule {}
