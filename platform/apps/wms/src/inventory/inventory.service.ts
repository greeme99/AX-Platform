// Warehouse·Location SSOT와 재고 Balance 조회를 회사 경계 안에서 관리한다.
import { Injectable } from "@nestjs/common";
import { Prisma } from "../../node_modules/.prisma-wms/client";
import { v7 as uuidv7 } from "uuid";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";
import type { CreateLocationDto, CreateWarehouseDto, ListLocationsQuery, ListStockQuery, StockSnapshotQuery } from "./dto/inventory.dto";

@Injectable()
export class InventoryService {
  constructor(private readonly prisma: PrismaService) {}

  listWarehouses(companyCode?: string) {
    return this.prisma.warehouse.findMany({ where: companyCode ? { companyCode } : {}, orderBy: { code: "asc" } });
  }

  async createWarehouse(dto: CreateWarehouseDto, tokenCompany: string | undefined, actorId: string) {
    this.assertCompany(dto.companyCode, tokenCompany);
    return this.prisma.$transaction(async (tx) => {
      const warehouse = await tx.warehouse.create({ data: { id: uuidv7(), code: dto.warehouseCode, name: dto.warehouseName, companyCode: dto.companyCode } });
      await tx.auditLog.create({ data: { id: uuidv7(), actorId, action: "WAREHOUSE_CREATED", resource: "Warehouse", resourceId: warehouse.id, companyCode: dto.companyCode } });
      return warehouse;
    });
  }

  listLocations(companyCode: string | undefined, query: ListLocationsQuery) {
    return this.prisma.location.findMany({
      where: { warehouse: { ...(companyCode ? { companyCode } : {}), ...(query.warehouseCode ? { code: query.warehouseCode } : {}) }, ...(query.status ? { status: query.status } : {}) },
      include: { warehouse: true }, orderBy: [{ warehouse: { code: "asc" } }, { code: "asc" }],
    });
  }

  async createLocation(dto: CreateLocationDto, companyCode: string | undefined, actorId: string) {
    const warehouse = await this.prisma.warehouse.findFirst({ where: { code: dto.warehouseCode, ...(companyCode ? { companyCode } : {}), status: "ACTIVE" } });
    if (!warehouse) throw this.notFound("Warehouse");
    return this.prisma.$transaction(async (tx) => {
      const location = await tx.location.create({ data: { id: uuidv7(), warehouseId: warehouse.id, code: dto.locationCode, type: dto.locationType } });
      await tx.auditLog.create({ data: { id: uuidv7(), actorId, action: "LOCATION_CREATED", resource: "Location", resourceId: location.id, companyCode: warehouse.companyCode } });
      return location;
    });
  }

  async listStock(companyCode: string | undefined, query: ListStockQuery) {
    const balances = await this.prisma.stockBalance.findMany({
      where: {
        warehouse: { ...(companyCode ? { companyCode } : {}), ...(query.warehouseCode ? { code: query.warehouseCode } : {}) },
        ...(query.locationCode ? { location: { code: query.locationCode } } : {}),
        ...(query.itemId ? { itemId: query.itemId } : {}), ...(query.lotNo !== undefined ? { lotNo: query.lotNo } : {}),
      }, include: { warehouse: true, location: true }, orderBy: [{ itemId: "asc" }, { location: { code: "asc" } }],
    });
    const items = balances.map((b) => ({ warehouseCode: b.warehouse.code, locationCode: b.location.code, itemId: b.itemId, lotNo: b.lotNo || undefined, uom: b.uom, onHand: b.onHand.toString(), allocated: b.allocated.toString(), hold: b.hold.toString(), available: b.onHand.minus(b.allocated).minus(b.hold).toString(), updatedAt: b.updatedAt.toISOString() }));
    return query.availableOnly ? items.filter((item) => new Prisma.Decimal(item.available).gt(0)) : items;
  }

  async getStockSnapshot(companyCode: string | undefined, query: StockSnapshotQuery, requestedTraceId?: string) {
    if (query.asOf) throw new ProblemException({
      type: "https://ax.example/problems/historical-stock-snapshot-unavailable",
      title: "Historical Stock Snapshot unavailable",
      status: 409,
      detail: "Historical asOf requires approved allocation and hold temporal ledgers",
    });
    if (requestedTraceId && (!/^[A-Za-z0-9._:-]+$/.test(requestedTraceId) || requestedTraceId.length > 100)) {
      throw new ProblemException({ type: "https://ax.example/problems/invalid-trace-id", title: "Invalid X-Trace-Id", status: 400 });
    }
    const items = await this.listStock(companyCode, { warehouseCode: query.warehouseCode, itemId: query.itemId });
    return { snapshotAt: new Date().toISOString(), traceId: requestedTraceId ?? uuidv7(), items };
  }

  private assertCompany(body: string, token?: string) {
    if (token && body !== token) throw new ProblemException({ type: "https://ax.example/problems/company-scope", title: "Company scope mismatch", status: 403 });
  }
  private notFound(resource: string) { return new ProblemException({ type: "https://ax.example/problems/not-found", title: `${resource} not found`, status: 404 }); }
}
