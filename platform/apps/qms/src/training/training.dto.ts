// P13 교육 과정·이수 기록·문서 개정 재교육 입력 DTO를 검증한다.
import { IsBoolean, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from "class-validator";

export class CreateTrainingCourseDto {
  @IsString() @MaxLength(64) courseCode!: string;
  @IsString() @MaxLength(300) title!: string;
  @IsString() @MaxLength(64) targetRole!: string;
  @IsOptional() @IsString() @MaxLength(64) workCenter?: string;
  @IsOptional() @IsUUID() documentId?: string;
  @IsOptional() @IsInt() @Min(1) documentVersion?: number;
  @IsInt() @Min(1) @Max(3650) validityDays!: number;
  @IsOptional() @IsBoolean() mandatory?: boolean;
}

export class RecordTrainingCompletionDto {
  @IsString() @MaxLength(100) traineeId!: string;
  @IsISO8601() completedAt!: string;
  @IsOptional() @IsInt() @Min(0) @Max(100) score?: number;
}

export class TriggerRetrainingDto {
  @IsInt() @Min(1) newDocumentVersion!: number;
  @IsOptional() @IsString() @MaxLength(300) reason?: string;
}
