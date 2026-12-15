// 설비 보전(DEC-QMS-WEB-053). 1단계: 설비 마스터·변경 이력(등록·조회·수정·상태 변경).
// 모든 변경은 version 확인 + 감사로그 + append-only 이력. 계측기 참조는 같은 회사의 Equipment 존재 확인만 한다.
import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-qms/client";
import type { ActorContext } from "../auth/qms-auth";
import { parseVersion, PlatformService } from "../common/platform";
import { PrismaService } from "../prisma/prisma";
import type { AssetQueryDto, AssetStatusDto, CreateAssetDto, UpdateAssetDto } from "./maintenance.dto";
import { assertInstalledOn, assertStatusChange } from "./maintenance.policy";

type Tx = Prisma.TransactionClient;
type Asset = Prisma.MaintenanceAssetGetPayload<object>;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
const LIST = { id: true, assetNo: true, name: true, line: true, location: true, status: true, version: true } as const;

@Injectable()
export class MaintenanceService {
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  list(actor: ActorContext, q: AssetQueryDto) {
    return this.prisma.maintenanceAsset.findMany({ where: { companyCode: actor.companyCode, status: q.status, line: q.line }, select: LIST, orderBy: { assetNo: "asc" }, take: 200 });
  }

  async get(actor: ActorContext, id: string, db: Tx | PrismaService = this.prisma) {
    const row = await db.maintenanceAsset.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw new NotFoundException("Asset not found");
    return row;
  }

  // 상세 + 최근 이력 200건(최근 순).
  async detail(actor: ActorContext, id: string) {
    const asset = await this.get(actor, id);
    const events = await this.prisma.maintenanceAssetEvent.findMany({ where: { assetId: id, companyCode: actor.companyCode }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200 });
    return { ...asset, events };
  }

  private event(tx: Tx, actor: ActorContext, assetId: string, kind: string, extra: { fromStatus?: string; toStatus?: string; note?: string } = {}) {
    return tx.maintenanceAssetEvent.create({ data: { id: uuidv7(), companyCode: actor.companyCode, assetId, kind, createdBy: actor.actorId, ...extra } });
  }

  private async assertGauge(db: Tx | PrismaService, actor: ActorContext, id: string) {
    const found = await db.equipment.findFirst({ where: { id, companyCode: actor.companyCode }, select: { id: true } });
    if (!found) throw new UnprocessableEntityException("gaugeEquipmentId does not match any equipment of this company");
  }

  async create(actor: ActorContext, dto: CreateAssetDto) {
    const installed = dto.installedOn ? assertInstalledOn(dto.installedOn, new Date()) : undefined;
    return this.prisma.$transaction(async (tx) => {
      if (dto.gaugeEquipmentId) await this.assertGauge(tx, actor, dto.gaugeEquipmentId);
      const row = await tx.maintenanceAsset.create({ data: { id: uuidv7(), companyCode: actor.companyCode, assetNo: dto.assetNo, name: dto.name, line: dto.line, location: dto.location, gaugeEquipmentId: dto.gaugeEquipmentId, installedOn: installed, createdBy: actor.actorId } })
        .catch((error: unknown) => { throw isUniqueViolation(error) ? new ConflictException(`Asset ${dto.assetNo} already exists`) : error; });
      await this.event(tx, actor, row.id, "REGISTERED", { toStatus: row.status });
      await this.platform.audit(actor, "CREATE", "MaintenanceAsset", row.id, `${dto.assetNo} ${dto.name}`, tx, { after: { line: dto.line ?? null, status: row.status } });
      return row;
    });
  }

  // 상태·버전을 확인하고 갱신한 뒤 이력·감사로그를 남기는 공통 경로.
  private mutate(actor: ActorContext, id: string, rawVersion: string | undefined, fn: (tx: Tx, row: Asset) => Promise<{ data: Prisma.MaintenanceAssetUpdateManyMutationInput & { gaugeEquipmentId?: string | null }; kind: string; action: string; note?: string; fromStatus?: string; toStatus?: string; change: { before?: unknown; after?: unknown } }>) {
    const expected = parseVersion(rawVersion);
    return this.prisma.$transaction(async (tx) => {
      const row = await this.get(actor, id, tx);
      if (row.status === "RETIRED") throw new ConflictException("A retired asset cannot be changed");
      const { data, kind, action, note, fromStatus, toStatus, change } = await fn(tx, row);
      const done = await tx.maintenanceAsset.updateMany({ where: { id, companyCode: actor.companyCode, version: expected }, data: { ...data, version: { increment: 1 } } });
      if (done.count !== 1) throw new ConflictException("Version conflict");
      await this.event(tx, actor, id, kind, { fromStatus, toStatus, note });
      await this.platform.audit(actor, action, "MaintenanceAsset", id, note, tx, change);
      return this.get(actor, id, tx);
    });
  }

  update(actor: ActorContext, id: string, v: string | undefined, dto: UpdateAssetDto) {
    if (Object.values(dto).every((x) => x === undefined)) throw new BadRequestException("Nothing to update");
    return this.mutate(actor, id, v, async (tx, row) => {
      if (dto.gaugeEquipmentId) await this.assertGauge(tx, actor, dto.gaugeEquipmentId);
      const installed = dto.installedOn === undefined ? undefined : dto.installedOn === null ? null : assertInstalledOn(dto.installedOn, new Date());
      const data = { name: dto.name, line: dto.line, location: dto.location, gaugeEquipmentId: dto.gaugeEquipmentId, installedOn: installed };
      const changed = Object.entries(data).filter(([, x]) => x !== undefined).map(([k]) => k);
      return { data, kind: "UPDATED", action: "UPDATE", note: changed.join(","), change: { before: { name: row.name, line: row.line, location: row.location, gaugeEquipmentId: row.gaugeEquipmentId }, after: { changed } } };
    });
  }

  changeStatus(actor: ActorContext, id: string, v: string | undefined, dto: AssetStatusDto) {
    return this.mutate(actor, id, v, async (_tx, row) => {
      assertStatusChange(row.status, dto.status, dto.reason);
      return { data: { status: dto.status }, kind: "STATUS_CHANGED", action: "CHANGE_STATUS", note: dto.reason, fromStatus: row.status, toStatus: dto.status, change: { before: { status: row.status }, after: { status: dto.status } } };
    });
  }
}
