// HRP 도메인 Event 스키마 (ADR-025 Phase 2). 발행 주체는 AX-HRP(인사·조직 SoR). 소비자는 AX-AMP·AX-MES(Operator).
import type { DomainEventEnvelope } from "./index.js";

export interface EmployeeSyncedPayload {
  companyCode: string;
  empNo: string;
  name: string;
  deptCode: string;
  positionTitle?: string;
  email?: string;
  status: string;
  keycloakUserId?: string;
  skills?: string[];
  syncedAt: string; // RFC3339
}

export interface DepartmentSyncedPayload {
  companyCode: string;
  deptCode: string;
  deptName: string;
  parentDeptCode?: string;
  deptLevel: number;
  isActive: boolean;
  syncedAt: string; // RFC3339
}

export const HRP_EVENT_TYPES = {
  EMPLOYEE_SYNCED: "com.ax.hrp.employee.synced.v1",
  DEPARTMENT_SYNCED: "com.ax.hrp.department.synced.v1",
} as const;

export type HrpEventType = (typeof HRP_EVENT_TYPES)[keyof typeof HRP_EVENT_TYPES];

export type EmployeeSyncedEvent = DomainEventEnvelope<EmployeeSyncedPayload> & {
  type: typeof HRP_EVENT_TYPES.EMPLOYEE_SYNCED;
};
export type DepartmentSyncedEvent = DomainEventEnvelope<DepartmentSyncedPayload> & {
  type: typeof HRP_EVENT_TYPES.DEPARTMENT_SYNCED;
};

export type HrpEvent = EmployeeSyncedEvent | DepartmentSyncedEvent;
