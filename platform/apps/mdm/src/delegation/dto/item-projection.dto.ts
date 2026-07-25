// PLM→MDM 품목 투영 요청 DTO (ADR-023, 문서 23 §3.1).
// PLM Product/Revision의 릴리즈 결과를 MDM 품목 원장에 투영한다.
import { IsDateString, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ITEM_TYPES } from '../../common/enums';

export const SOURCE_SYSTEMS: string[] = ['PLM'];

export class ItemProjectionDto {
  /** 원천 시스템. 현재 PLM만 허용한다. */
  @IsIn(SOURCE_SYSTEMS) sourceSystem!: string;

  /** PLM Product.id. 상관키이자 멱등 2차 근거 (ADR-023 W-2). */
  @IsString() @MinLength(1) @MaxLength(64) sourceRefId!: string;

  /** MDM itemCode로 매핑되는 자연키 (3차 근거). */
  @IsString() @MinLength(1) @MaxLength(50) productCode!: string;

  @IsString() @MinLength(1) @MaxLength(200) productName!: string;
  @IsOptional() @IsString() @MaxLength(200) productNameEn?: string;

  /** PLM ProductType. MDM ITEM_TYPES와 교집합만 허용한다 (문서 23 §3.3). */
  @IsIn(ITEM_TYPES) itemType!: string;

  @IsOptional() @IsString() @MaxLength(50) itemGroup?: string;
  @IsString() @MinLength(1) @MaxLength(10) baseUom!: string;
  @IsOptional() @IsString() @MaxLength(500) spec?: string;

  /** 반영 대상 개정코드. 단조 검사 기준 (ADR-023 W-3). */
  @IsString() @MinLength(1) @MaxLength(20) revisionCode!: string;

  @IsOptional() @IsString() @MaxLength(100) drawingNo?: string;
  @IsOptional() @IsDateString({ strict: true }) effectiveFrom?: string;

  /** 토큰 클레임과 대조한다. 불일치 시 403 (ADR-023 W-5). */
  @IsString() @MinLength(1) @MaxLength(10) companyCode!: string;

  @IsOptional() @IsString() @MaxLength(10) plantCode?: string;

  /** PLM ItemRevision.id. 감사 추적용이며 저장하지 않는다. */
  @IsOptional() @IsString() @MaxLength(64) revisionId?: string;
}

export type ProjectionAction = 'CREATED' | 'UPDATED' | 'NOOP_STALE' | 'NOOP_SAME';

export interface ItemProjectionResult {
  /** MDM이 채번한 품목 id. PLM은 이 값을 Product.legacyMdmItemId에 기록한다. */
  mdmItemId: string;
  itemCode: string;
  revision: string;
  /** 실제 변경이 일어났는지. 단조 검사로 무시되면 false. */
  applied: boolean;
  action: ProjectionAction;
  eventType: string | null;
  eventId: string | null;
}
