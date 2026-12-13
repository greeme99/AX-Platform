// Engineering Document 메타데이터 및 리비전 특별특성(CC/SC/KPC) 입력을 검증한다.
import { IsEnum, IsOptional, IsString, IsUrl, IsUUID, Matches, MaxLength, MinLength } from "class-validator";
import { CharacteristicCategory, DocumentStatus } from "../../../node_modules/.prisma-plm/client";

export class ListDocumentsQuery {
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsUUID() revisionId?: string;
  @IsOptional() @IsEnum(DocumentStatus) status?: DocumentStatus;
}

export class CreateDocumentDto {
  @IsString() @MinLength(1) @MaxLength(100) documentNo!: string;
  @IsString() @MinLength(1) @MaxLength(20) revision!: string;
  @IsString() @MinLength(1) @MaxLength(200) title!: string;
  @IsUrl({ require_protocol: true, protocols: ["https", "http", "s3", "minio"] }) @MaxLength(2000) storageUri!: string;
  @Matches(/^[a-fA-F0-9]{64}$/, { message: "checksum must be a 64-character hex SHA-256" }) checksum!: string;
  @IsOptional() @IsString() @MaxLength(100) mimeType?: string;
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsUUID() revisionId?: string;
  @IsOptional() @IsString() @MaxLength(30) sourceSystem?: string;
  @IsOptional() @IsString() @MaxLength(100) sourceRefId?: string;
}

export class ReleaseDocumentDto {
  @IsString() @MinLength(1) @MaxLength(2000) comment!: string;
}

export class CreateCharacteristicDto {
  @IsString() @MinLength(1) @MaxLength(50) code!: string;
  @IsString() @MinLength(1) @MaxLength(200) name!: string;
  @IsEnum(CharacteristicCategory) category!: CharacteristicCategory;
  @IsOptional() @IsString() @MaxLength(50) nominalValue?: string;
  @IsOptional() @IsString() @MaxLength(50) lowerLimit?: string;
  @IsOptional() @IsString() @MaxLength(50) upperLimit?: string;
  @IsOptional() @IsString() @MaxLength(20) unit?: string;
  @IsOptional() @IsString() @MaxLength(100) drawingRef?: string;
}
