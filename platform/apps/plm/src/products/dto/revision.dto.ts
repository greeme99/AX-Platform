// Item Revision 생성·수정·검토·Release 입력을 검증한다.
import { IsDateString, IsOptional, IsString, IsUUID, MaxLength, MinLength } from "class-validator";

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
