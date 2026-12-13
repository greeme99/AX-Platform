// 문서관리 API의 신뢰 경계 입력을 검증한다.
import { IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from "class-validator";

export const DOCUMENT_CATEGORIES = ["SOP", "WORK_INSTRUCTION", "INSPECTION_STANDARD", "FORM", "MANUAL", "OTHER"] as const;
const REVISION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,15}$/;

export class CreateDocumentDto {
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/) docNo!: string;
  @IsString() @IsNotEmpty() @MaxLength(300) title!: string;
  @IsIn(DOCUMENT_CATEGORIES) category!: string;
  @Matches(REVISION) revision!: string;
  @IsString() @IsNotEmpty() @MaxLength(2000) changeSummary!: string;
}
export class CreateDocumentVersionDto {
  @Matches(REVISION) revision!: string;
  @IsString() @IsNotEmpty() @MaxLength(2000) changeSummary!: string;
}
export class SignatureDto { @IsString() @IsNotEmpty() @MaxLength(2000) comment!: string; }
export class DocumentReviewDto extends SignatureDto { @IsIn(["APPROVED", "CHANGES_REQUESTED"]) result!: "APPROVED" | "CHANGES_REQUESTED"; }
export class DocumentListQueryDto {
  @IsOptional() @IsIn(DOCUMENT_CATEGORIES) category?: string;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}
