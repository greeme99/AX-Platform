// 인증 Claim을 회사 경계와 감사기록에 필요한 실행자 정보로 변환한다.
import type { AuthenticatedRequest } from "./plm-auth.guard";

export interface ActorContext {
  actorId: string;
  companyCode: string;
  roles: string[];
  traceId?: string;
}

export function actorContext(request: AuthenticatedRequest): ActorContext {
  const trace = request.headers["x-trace-id"];
  return {
    actorId: request.claims?.sub ?? "dual-mode",
    companyCode: request.claims?.companyCode ?? "dual-mode",
    roles: request.claims?.roles ?? [],
    traceId: Array.isArray(trace) ? trace[0] : trace,
  };
}
