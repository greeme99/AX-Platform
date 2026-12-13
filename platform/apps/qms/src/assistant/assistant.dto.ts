// AI-assistant 질의 입력 검증(P9).
import { Transform } from "class-transformer";
import { IsString, MaxLength, MinLength } from "class-validator";

export class AskDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value)) @IsString() @MinLength(2) @MaxLength(1000) question!: string;
}
