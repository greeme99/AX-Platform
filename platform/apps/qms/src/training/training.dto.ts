// 교육체계 API의 신뢰 경계 입력을 검증한다(P13, DEC-QMS-WEB-039). expiresAt·documentRevision·recordedBy는 입력받지 않고 서버가 정한다.
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from "class-validator";
import { TRAINING_STATES, type TrainingState, EXAM_CHOICES_MAX, EXAM_QUESTIONS_MAX, RESULTS, SESSION_BATCH_MAX, TARGET_ROLES } from "./training.policy";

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
  @IsOptional() @IsIn(TRAINING_STATES) state?: TrainingState;
}

// DEC-QMS-WEB-051. 상태·생성자는 입력받지 않는다.
export class CreateTrainingSessionDto {
  @IsDateString() startsAt!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100) location?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100) instructor?: string;
  @IsInt() @Min(1) @Max(500) capacity!: number;
}
export class EnrollTraineesDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(SESSION_BATCH_MAX) @ArrayUnique() @Transform(({ value }) => (Array.isArray(value) ? value.map((v) => (typeof v === "string" ? v.trim() : v)) : value)) @IsString({ each: true }) @IsNotEmpty({ each: true }) @MaxLength(100, { each: true }) traineeIds!: string[];
}
export class AttendanceEntryDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) traineeId!: string;
  @IsBoolean() attended!: boolean;
}
export class RecordAttendanceDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(SESSION_BATCH_MAX) @ValidateNested({ each: true }) @Type(() => AttendanceEntryDto) entries!: AttendanceEntryDto[];
}

// DEC-QMS-WEB-051-2. 시험 정의(전체 교체)와 응시.
export class ExamQuestionDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(500) text!: string;
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(EXAM_CHOICES_MAX) @Transform(({ value }) => (Array.isArray(value) ? value.map((v) => (typeof v === "string" ? v.trim() : v)) : value)) @IsString({ each: true }) @IsNotEmpty({ each: true }) @MaxLength(200, { each: true }) choices!: string[];
  @IsInt() @Min(0) @Max(EXAM_CHOICES_MAX - 1) answer!: number;
}
export class PutTrainingExamDto {
  @IsInt() @Min(1) @Max(100) passScore!: number;
  @IsInt() @Min(1) @Max(10) maxAttempts!: number;
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(EXAM_QUESTIONS_MAX) @ValidateNested({ each: true }) @Type(() => ExamQuestionDto) questions!: ExamQuestionDto[];
}
export class SubmitExamDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(EXAM_QUESTIONS_MAX) @IsInt({ each: true }) answers!: number[];
}

export class TrainingAlertQueryDto {
  @IsOptional() @IsIn(["true", "false"]) all?: string;
}
