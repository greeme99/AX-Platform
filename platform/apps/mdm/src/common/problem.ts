// RFC 9457 Problem Details 예외 (ADR-004 표준 오류 모델).
import { HttpException } from '@nestjs/common';

export interface ProblemInit {
  status: number;
  title: string;
  detail?: string;
  type?: string;
  errors?: Array<{ field: string; message: string }>;
}

export class ProblemException extends HttpException {
  constructor(init: ProblemInit) {
    super(
      {
        type: init.type ?? 'about:blank',
        title: init.title,
        status: init.status,
        detail: init.detail,
        errors: init.errors,
      },
      init.status,
    );
  }
}
