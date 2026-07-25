// PLM 도메인 Event 계약 (06 ADR-017 승인 범위). 설계 원본 Revision·설계변경(ECR/ECO) 확정 사실을 전사에 공표한다.
// 원본 계약: AX-PLM/domains/core/contracts/plm-event-proposals.yaml (proposedEvents 3종을 그대로 승격).

export const PLM_EVENT_TYPES = {
  REVISION_RELEASED: "com.ax.plm.revision.released.v1",
  ENGINEERING_CHANGE_APPROVED: "com.ax.plm.engineering-change.approved.v1",
  ENGINEERING_CHANGE_COMPLETED: "com.ax.plm.engineering-change.completed.v1",
} as const;

/** ItemRevision이 RELEASED로 전이하고 직전 Current Revision이 SUPERSEDED될 때. businessKey `{companyCode}:{productId}:{revisionCode}`. */
export interface PlmRevisionReleasedPayload {
  productId: string;
  productCode: string;
  revisionId: string;
  revisionCode: string;
  status: "RELEASED";
  effectiveFrom: string;          // date (YYYY-MM-DD)
  effectiveTo?: string;           // date
  supersedesRevisionId?: string;
  changeId?: string;
  drawingNo?: string;
  companyCode: string;
}

export interface PlmChangeImpactedTarget {
  targetType: string;
  targetId: string;
}

/** ECR 또는 ECO가 APPROVED로 전이할 때. businessKey `{companyCode}:{changeNo}`. */
export interface PlmEngineeringChangeApprovedPayload {
  changeId: string;
  changeNo: string;
  changeType: "ECR" | "ECO";
  status: "APPROVED";
  approvedAt: string;             // RFC3339
  approvedBy: string;
  sourceSystem?: string;
  sourceRefType?: string;
  sourceRefId?: string;
  impactedTargets: PlmChangeImpactedTarget[];
  companyCode: string;
}

/** ECO 시행 Action과 새 Baseline 검증이 끝나 COMPLETED로 전이할 때. businessKey `{companyCode}:{changeNo}`. */
export interface PlmEngineeringChangeCompletedPayload {
  changeId: string;
  changeNo: string;
  status: "COMPLETED";
  completedAt: string;            // RFC3339
  releasedRevisionIds: string[];
  releasedStructureIds?: string[];
  sourceSystem?: string;
  sourceRefType?: string;
  sourceRefId?: string;
  companyCode: string;
}
