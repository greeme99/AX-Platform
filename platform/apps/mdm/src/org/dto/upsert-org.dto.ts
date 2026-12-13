// 조직 마스터 Upsert DTO — 회사(PUT /org/companies/:code)·사업장(PUT /org/companies/:code/plants/:plantCode).
import { IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { MASTER_STATUS } from '../../common/enums';

export class UpsertCompanyDto {
  @IsString() @MaxLength(200) companyName!: string;
  @IsOptional() @IsString() @Length(2, 2) countryCode?: string;
  @IsOptional() @IsString() @Length(3, 3) currency?: string;
  @IsOptional() @IsIn(MASTER_STATUS) status?: string;
}

export class UpsertPlantDto {
  @IsString() @MaxLength(200) plantName!: string;
  @IsOptional() @IsIn(MASTER_STATUS) status?: string;
}
