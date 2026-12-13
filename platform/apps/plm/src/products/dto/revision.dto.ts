// Item Revision 생성·수정·검토·Release·조회 입력을 검증한다.
import { IsDateString, IsEnum, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from "class-validator";
import { RevisionStatus } from "../../../node_modules/.prisma-plm/client";

export class ListRevisionsQuery {
  @IsOptional() @IsEnum(RevisionStatus) status?: RevisionStatus;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "asOf must be a YYYY-MM-DD date" }) asOf?: string;
}

export class CreateRevisionDto {
  @IsString() @MinLength(1) @MaxLength(20) revisionCode!: string;
  @IsOptional() @IsString() @MaxLength(2000) spec?: string;
  @IsOptional() @IsString() @MaxLength(100) drawingNo?: string;
  @IsOptional() @IsDateString({ strict: true }) effectiveFrom?: string;
  @IsOptional() @IsUUID() supersedesRevisionId?: string;
  @IsOptional() @IsUUID() changeId?: string;
}

export class UpdateRevisionDto {
  @IsOptional() @IsString() @MaxLength(2000) spec?: string;
  @IsOptional() @IsString() @MaxLength(100) drawingNo?: string;
  @IsOptional() @IsDateString({ strict: true }) effectiveFrom?: string;
  @IsOptional() @IsDateString({ strict: true }) effectiveTo?: string;
}

export class ReviewRevisionDto {
  @IsString() @MinLength(1) @MaxLength(2000) comment!: string;
}

export class ReleaseRevisionDto {
  @IsString() @MinLength(1) @MaxLength(2000) comment!: string;
}
