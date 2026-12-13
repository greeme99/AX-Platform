// 교육체계 API의 신뢰 경계 입력을 검증한다(P13, DEC-QMS-WEB-039). expiresAt·documentRevision·recordedBy는 입력받지 않고 서버가 정한다.
import { Transform } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf } from "class-validator";
import { RESULTS, TARGET_ROLES } from "./training.policy";

const NO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export class CreateTrainingCourseDto {
  @Matches(NO) courseNo!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(200) title!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(TARGET_ROLES.length) @ArrayUnique() @IsIn(TARGET_ROLES, { each: true }) targetRoles!: string[];
  @IsOptional() @IsUUID() documentId?: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(120) validityMonths?: number | null;
  @IsOptional() @IsBoolean() blockInspection?: boolean;
}
// 생략 = 변경 없음, documentId·validityMonths는 null이면 해제.
export class UpdateTrainingCourseDto {
  @ValidateIf((_, v) => v !== undefined) @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(200) title?: string;
  @ValidateIf((_, v) => v !== undefined) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(TARGET_ROLES.length) @ArrayUnique() @IsIn(TARGET_ROLES, { each: true }) targetRoles?: string[];
  @IsOptional() @IsUUID() documentId?: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(120) validityMonths?: number | null;
  @ValidateIf((_, v) => v !== undefined) @IsBoolean() blockInspection?: boolean;
  @ValidateIf((_, v) => v !== undefined) @IsBoolean() active?: boolean;
}
export class CreateTrainingRecordDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) traineeId!: string;
  // 생략하면 서버 현재 시각. 미래 시각은 422.
  @IsOptional() @IsDateString() completedAt?: string;
  @IsIn(RESULTS) result!: (typeof RESULTS)[number];
}
export class TrainingMatrixQueryDto {
  @IsOptional() @IsUUID() courseId?: string;
}
