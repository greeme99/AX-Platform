// Engineering Change(ECR/ECO) 생성·영향분석·Action·승인·완료 입력을 검증한다.
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from "class-validator";
import {
  ChangeActionStatus,
  ChangeActionType,
  ChangePriority,
  ChangeStatus,
  ChangeType,
  ImpactDisposition,
  ImpactTargetType,
  ImpactType,
} from "../../../node_modules/.prisma-plm/client";

export class ListChangesQuery {
  @IsOptional() @IsEnum(ChangeType) type?: ChangeType;
  @IsOptional() @IsEnum(ChangeStatus) status?: ChangeStatus;
  @IsOptional() @IsString() @MaxLength(30) sourceSystem?: string;
  @IsOptional() @IsString() @MaxLength(100) sourceRefId?: string;
}

export class CreateChangeDto {
  @IsEnum(ChangeType) type!: ChangeType;
  @IsString() @MinLength(1) @MaxLength(200) title!: string;
  @IsString() @MinLength(1) @MaxLength(2000) reason!: string;
  @IsEnum(ChangePriority) priority!: ChangePriority;
  @IsOptional() @IsString() @MaxLength(30) sourceSystem?: string;
  @IsOptional() @IsString() @MaxLength(50) sourceRefType?: string;
  @IsOptional() @IsString() @MaxLength(100) sourceRefId?: string;
  @IsOptional() @IsUUID() parentEcrId?: string;
}

export class CreateImpactDto {
  @IsEnum(ImpactTargetType) targetType!: ImpactTargetType;
  @IsString() @MinLength(1) @MaxLength(100) targetId!: string;
  @IsEnum(ImpactType) impactType!: ImpactType;
  @IsEnum(ImpactDisposition) disposition!: ImpactDisposition;
  @IsOptional() @IsString() @MaxLength(2000) comment?: string;
}

export class CreateActionDto {
  @IsEnum(ChangeActionType) actionType!: ChangeActionType;
  @IsString() @MinLength(1) @MaxLength(100) ownerId!: string;
  @IsOptional() @IsDateString() dueAt?: string;
  @IsOptional() @IsString() @MaxLength(200) resultRef?: string;
}

export class UpdateActionDto {
  @IsOptional() @IsEnum(ChangeActionStatus) status?: ChangeActionStatus;
  @IsOptional() @IsDateString() dueAt?: string;
  @IsOptional() @IsString() @MaxLength(200) resultRef?: string;
}

export class ApproveChangeDto {
  @IsString() @MinLength(1) @MaxLength(2000) comment!: string;
}

export class RejectChangeDto {
  @IsString() @MinLength(1) @MaxLength(2000) reason!: string;
}

export class CompleteChangeDto {
  @IsString() @MinLength(1) @MaxLength(2000) comment!: string;
  @IsArray() @ArrayMinSize(1) @IsUUID(undefined, { each: true }) releaseRevisionIds!: string[];
  @IsOptional() @IsArray() @IsUUID(undefined, { each: true }) releaseStructureIds?: string[];
}
