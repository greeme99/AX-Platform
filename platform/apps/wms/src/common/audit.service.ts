// 권한·상태변경 감사기록을 WMS 스키마에 append-only로 저장한다.
import { Injectable } from "@nestjs/common";
import { Prisma, type AuditLog } from "../../node_modules/.prisma-wms/client";
import { v7 as uuidv7 } from "uuid";
import { PrismaService } from "../prisma/prisma.service";

type AuditClient = Prisma.TransactionClient | PrismaService;

export interface AuditInput {
  actorId: string;
  action: string;
  resource: string;
  resourceId?: string;
  companyCode: string;
  detail?: Record<string, unknown>;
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
        action: input.action,
        resource: input.resource,
        resourceId: input.resourceId,
        companyCode: input.companyCode,
        detail: input.detail as Prisma.InputJsonValue | undefined,
        traceId: input.traceId,
      },
    });
  }
}
