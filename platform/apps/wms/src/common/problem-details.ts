// RFC 9457 Problem Details 응답과 도메인 예외를 정의한다.
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  traceId?: string;
}

export class ProblemException extends Error {
  constructor(public readonly problem: Omit<ProblemDetails, "instance" | "traceId">) {
    super(problem.detail ?? problem.title);
    this.name = "ProblemException";
  }
}
