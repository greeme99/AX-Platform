// 권한·상태변경 감사기록을 PLM 스키마에 append-only로 저장한다.
import { Injectable } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma, type AuditLog } from "../../node_modules/.prisma-plm/client";
import { PrismaService } from "../prisma/prisma.service";

type AuditClient = Prisma.TransactionClient | PrismaService;

export interface AuditInput {
  actorId: string;
  roles: string[];
  action: string;
  resource: string;
  resourceId?: string;
  companyCode: string;
  reason?: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  traceId?: string;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  record(input: AuditInput, tx: AuditClient = this.prisma): Promise<AuditLog> {
    return tx.auditLog.create({
      data: {
        id: uuidv7(),
        actorId: input.actorId,
        roles: input.roles,
        action: input.action,
        resource: input.resource,
        resourceId: input.resourceId,
        companyCode: input.companyCode,
        reason: input.reason,
        before: input.before as Prisma.InputJsonValue | undefined,
        after: input.after as Prisma.InputJsonValue | undefined,
        traceId: input.traceId,
      },
    });
  }
}
