// 채번 서비스 — code_rules 패턴으로 ITEM/PARTNER 코드를 생성한다 (07 §4, DDL code_rules). last_seq를 원자적으로 증가시킨다.
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class CodeNumberingService {
  constructor(private readonly prisma: PrismaService) {}

  async next(entity: 'ITEM' | 'PARTNER', typeToken?: string): Promise<string> {
    const rule = await this.prisma.codeRule.update({
      where: { entity },
      data: { lastSeq: { increment: 1 } },
    });
    return this.render(rule.pattern, rule.lastSeq, typeToken);
  }

  // 패턴 토큰. {TYPE:n} = typeToken을 n자리로, {SEQ:n} = 시퀀스를 0채움 n자리로.
  private render(pattern: string, seq: bigint, typeToken?: string): string {
    return pattern.replace(/\{(TYPE|SEQ):(\d+)\}/g, (_m: string, kind: string, widthStr: string): string => {
      const width = Number(widthStr);
      if (kind === 'TYPE') {
        return (typeToken ?? '').toUpperCase().slice(0, width).padEnd(width, 'X');
      }
      return seq.toString().padStart(width, '0');
    });
  }
}
