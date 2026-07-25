// 수주 확정 DTO — 출하 창고와 요청 출고일. 확정 시 출하지시를 발행한다(ADR-016).
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ConfirmSalesOrderDto {
  @IsString() @MaxLength(30) warehouseCode!: string;
  @IsOptional() @IsString() requestedShipAt?: string;
}
