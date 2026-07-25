// 전체·부분 재고할당 정책 입력을 검증한다.
import { IsBoolean, IsOptional } from "class-validator";
export class AllocateOutboundDto {
  @IsOptional() @IsBoolean() allowPartial?: boolean = true;
}
