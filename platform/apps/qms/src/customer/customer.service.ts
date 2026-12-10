// 고객 마스터·SLA(DEC-QMS-WEB-050-1). 기존 불만의 문자열 customerCode는 그대로 두고 마스터는 참조용이다.
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { CreateCustomerDto, CustomerQueryDto, UpdateCustomerDto } from "./customer.dto";
import { DEFAULT_SLA, parseSla } from "./customer.policy";

const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

@Injectable()
export class CustomerService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  private async get(actor: ActorContext, id: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const row = await db.customer.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("Customer not found");
    return row;
  }
  list(actor: ActorContext, q: CustomerQueryDto) {
    return this.prisma.customer.findMany({
      where: { companyCode: actor.companyCode, ...(q.q ? { OR: [{ code: { contains: q.q, mode: "insensitive" as const } }, { name: { contains: q.q, mode: "insensitive" as const } }] } : {}) },
      orderBy: { code: "asc" }, take: 500,
    });
  }
  getOne(actor: ActorContext, id: string) { return this.get(actor, id); }

  create(actor: ActorContext, dto: CreateCustomerDto) {
    const sla = dto.sla === undefined ? DEFAULT_SLA : parseSla(dto.sla);
    const portalEnabled = dto.portalEnabled ?? false;
    if (portalEnabled && !dto.contactEmail) throw new UnprocessableEntityException("contactEmail is required to enable the portal");
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.customer.create({ data: { id: uuidv7(), companyCode: actor.companyCode, code: dto.code, name: dto.name, contactEmail: dto.contactEmail, portalEnabled, sla: sla as unknown as Prisma.InputJsonValue, createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`Customer ${dto.code} already exists`) : error; });
      await this.platform.audit(actor, "CREATE", "Customer", row.id, dto.code, tx, { after: { code: dto.code, name: dto.name, portalEnabled, sla } });
      return row;
    });
  }

  // 낙관적 잠금 + 감사로그. 행 잠금은 updateMany의 version 조건으로 건다.
  update(actor: ActorContext, id: string, rawVersion: string | undefined, dto: UpdateCustomerDto) {
    if (dto.name === undefined && dto.contactEmail === undefined && dto.portalEnabled === undefined && dto.active === undefined && dto.sla === undefined) throw new UnprocessableEntityException("at least one field is required");
    const sla = dto.sla === undefined ? undefined : parseSla(dto.sla);
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.get(actor, id, tx);
      if (row.version !== expected) throw new ConflictException("Version conflict");
      const email = dto.contactEmail ?? row.contactEmail;
      const portalEnabled = dto.portalEnabled ?? row.portalEnabled;
      const active = dto.active ?? row.active;
      if (portalEnabled && !email) throw new UnprocessableEntityException("contactEmail is required to enable the portal");
      if (portalEnabled && !active) throw new UnprocessableEntityException("An inactive customer cannot use the portal");
      const result = await tx.customer.updateMany({
        where: { id, companyCode: actor.companyCode, version: expected },
        data: { name: dto.name, contactEmail: dto.contactEmail, portalEnabled, active, ...(sla ? { sla: sla as unknown as Prisma.InputJsonValue } : {}), version: { increment: 1 } },
      });
      if (result.count !== 1) throw new ConflictException("Version conflict");
      await this.platform.audit(actor, "UPDATE", "Customer", id, undefined, tx, {
        before: { name: row.name, contactEmail: row.contactEmail, portalEnabled: row.portalEnabled, active: row.active, sla: row.sla },
        after: { name: dto.name ?? row.name, contactEmail: email, portalEnabled, active, sla: sla ?? row.sla },
      });
      return this.get(actor, id, tx);
    });
  }
}
