// PLM→MDM EBOM 위임 엔드포인트 — Gateway 외부 노출 금지 내부 경로(ADR-023·025).
import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { AllowRoles } from '../auth/allow-roles.decorator';
import { BomProjectionService, type BomProjectionInput } from './bom-projection.service';

@Controller('internal/plm')
export class BomProjectionController {
  constructor(private readonly service: BomProjectionService) {}

  @AllowRoles('plm:engineer', 'plm:admin', 'mdm:admin', 'platform:admin')
  @Post('bom-projection')
  @HttpCode(200)
  project(@Body() body: BomProjectionInput) {
    return this.service.project(body);
  }
}
