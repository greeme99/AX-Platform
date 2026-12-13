// 내부감사·지적사항·통합 조치 API의 신뢰 경계 입력을 검증한다(P7).
import { Transform } from "class-transformer";
import { IsIn, IsNotEmpty, IsOptional, IsString, IsUrl, IsUUID, Matches, MaxLength } from "class-validator";
import { ACTION_SOURCES, AUDIT_TYPES, GRADES, ITEM_RESULTS, STANDARDS } from "./audit.policy";

const NO = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ACTOR_ID = /^[A-Za-z0-9._:@-]{1,100}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

export const AUDIT_STATUSES = ["PLANNED", "IN_PROGRESS", "COMPLETED", "CLOSED"] as const;
export const ACTION_STATUSES = ["OPEN", "COMPLETED", "VERIFIED", "CANCELLED"] as const;

export class CreateAuditDto {
  @Matches(NO) auditNo!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) title!: string;
  @IsIn(STANDARDS) standard!: (typeof STANDARDS)[number];
  @IsIn(AUDIT_TYPES) auditType!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(128) area!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) scope!: string;
  @Matches(DATE) plannedDate!: string;
}
export class AuditQueryDto {
  @IsOptional() @IsIn(AUDIT_STATUSES) status?: string;
}
export class AnswerItemDto {
  @IsIn(ITEM_RESULTS) result!: (typeof ITEM_RESULTS)[number];
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) note?: string;
}
export class CreateFindingDto {
  @IsOptional() @Matches(/^Q\d{2}$/) checklistCode?: string;
  @IsOptional() @Matches(/^[A-Za-z0-9.]{1,32}$/) clause?: string;
  @IsIn(GRADES) grade!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(4000) description!: string;
}
export class FindingQueryDto {
  @IsOptional() @IsIn(["OPEN", "CLOSED"]) status?: string;
}

export class CreateActionDto {
  @IsIn(ACTION_SOURCES) sourceType!: (typeof ACTION_SOURCES)[number];
  @IsUUID() sourceId!: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(300) title!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(4000) description?: string;
  @Matches(ACTOR_ID) ownerId!: string;
  @Matches(DATE) dueDate!: string;
}
export class ActionQueryDto {
  @IsOptional() @IsIn([...ACTION_SOURCES, "CAPA"]) sourceType?: string;
  @IsOptional() @IsUUID() sourceId?: string;
  @IsOptional() @IsIn(ACTION_STATUSES) status?: string;
  @IsOptional() @Matches(ACTOR_ID) ownerId?: string;
}
export class CompleteActionDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) note!: string;
  @IsOptional() @IsUrl({ protocols: ["http", "https"], require_protocol: true }) @MaxLength(2000) evidenceUri?: string;
}
export class VerifyActionDto {
  @IsIn(["VERIFIED", "REJECTED"]) result!: "VERIFIED" | "REJECTED";
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) comment?: string;
}
export class CancelActionDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string;
}
