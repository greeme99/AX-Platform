// 수주 상태 전이 정책 — 순수 함수 (ADR-015·016, Order-to-Cash). DB·NestJS 비의존.
// C1 진성 관통 체인의 상태 가드다. 회귀 시 여기가 가장 먼저 깨진다(D-ERP-01).
import { ProblemException } from '../common/problem';

export type SalesOrderStatus = 'DRAFT' | 'CONFIRMED' | 'CANCELLED';

/** 확정은 DRAFT에서만 허용한다. 확정·취소 상태에서 재확정 금지. */
export function assertConfirmable(status: string): void {
  if (status !== 'DRAFT') {
    throw new ProblemException({
      status: 409,
      title: 'Invalid state',
      detail: `DRAFT만 확정할 수 있습니다(현재 ${status})`,
    });
  }
}

/** 직접 취소는 DRAFT에서만. 확정 후 취소는 보상 흐름이 필요하다(proposal §2.3). */
export function assertCancellable(status: string): void {
  if (status !== 'DRAFT') {
    throw new ProblemException({
      status: 409,
      title: 'Invalid state',
      detail: `확정 후 취소는 보상 흐름이 필요합니다(현재 ${status})`,
    });
  }
}
