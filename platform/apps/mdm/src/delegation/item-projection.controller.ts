// PLM→MDM 위임 엔드포인트 (ADR-023 W-1, 문서 23 §3.1).
// 공개 POST /items를 재사용하지 않는다. 위임 트래픽만 받으며 Gateway 외부 노출을 금지한다.
import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { AllowRoles } from '../auth/allow-roles.decorator';
import type { AuthedRequest } from '../auth/ax-jwt.guard';
import { ItemProjectionDto, type ItemProjectionResult } from './dto/item-projection.dto';
import { ItemProjectionService } from './item-projection.service';

@Controller('internal/plm')
export class ItemProjectionController {
  constructor(private readonly service: ItemProjectionService) {}

  @Post('item-projection')
  @HttpCode(200)
  // W-5. PLM 업무 역할 또는 MDM 운영 역할만 호출한다. 인증 자체는 우회하지 않는다.
  @AllowRoles('plm:engineer', 'plm:reviewer', 'plm:approver', 'plm:admin', 'mdm:operator', 'mdm:admin')
  project(@Req() request: AuthedRequest, @Body() dto: ItemProjectionDto): Promise<ItemProjectionResult> {
    // 회사 경계는 토큰 클레임을 신뢰한다. dual 모드(dev)는 클레임이 없어 검사를 건너뛴다.
    return this.service.project(dto, request.axClaims?.companyCode);
  }
}
