// 채번 서비스 — code_rules 패턴으로 ITEM/PARTNER 코드를 생성한다 (07 §4, DDL code_rules). last_seq를 원자적으로 증가시킨다.
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { renderCodePattern } from './code-pattern';

@Injectable()
export class CodeNumberingService {
  constructor(private readonly prisma: PrismaService) {}

  async next(entity: string, typeToken?: string): Promise<string> {
    const rule = await this.prisma.codeRule.update({
      where: { entity },
      data: { lastSeq: { increment: 1 } },
    });
    return renderCodePattern(rule.pattern, rule.lastSeq, typeToken);
  }
}
