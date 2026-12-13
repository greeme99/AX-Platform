// 조직 마스터 API — /org/companies, /org/companies/:code/plants. 쓰기는 전역 AxJwtGuard(mdm operator+)가 보호한다.
import { BadRequestException, Body, Controller, Get, Param, Put } from '@nestjs/common';
import { OrgService } from './org.service';
import { UpsertCompanyDto, UpsertPlantDto } from './dto/upsert-org.dto';

const CODE = /^[A-Z0-9_-]{1,10}$/;

function assertCode(value: string, label: string): string {
  const v = value.trim().toUpperCase();
  if (!CODE.test(v)) throw new BadRequestException(`${label} 형식 오류: ${value}`);
  return v;
}

@Controller('org')
export class OrgController {
  constructor(private readonly service: OrgService) {}

  @Get('companies')
  listCompanies() {
    return this.service.listCompanies();
  }

  @Get('companies/:code/plants')
  listPlants(@Param('code') code: string) {
    return this.service.listPlants(assertCode(code, 'companyCode'));
  }

  @Put('companies/:code')
  upsertCompany(@Param('code') code: string, @Body() dto: UpsertCompanyDto) {
    return this.service.upsertCompany(assertCode(code, 'companyCode'), dto);
  }

  @Put('companies/:code/plants/:plantCode')
  upsertPlant(@Param('code') code: string, @Param('plantCode') plantCode: string, @Body() dto: UpsertPlantDto) {
    return this.service.upsertPlant(assertCode(code, 'companyCode'), assertCode(plantCode, 'plantCode'), dto);
  }
}
