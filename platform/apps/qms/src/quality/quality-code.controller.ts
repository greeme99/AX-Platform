// QMS 불량코드·검사특성 코드 마스터 SSOT 조회·Upsert 및 Outbox 발행을 담당한다(G10).
import { randomUUID } from "crypto";
import { Body, Controller, Get, Param, Put, Query, Req } from "@nestjs/common";
import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext } from "../auth/qms-auth";
import { PrismaService } from "../prisma/prisma";

class UpsertDefectCodeDto {
  @IsString() @MaxLength(200) defectName!: string;
  @IsOptional() @IsString() @MaxLength(64) category?: string;
  @IsOptional() @IsIn(["MINOR", "MAJOR", "CRITICAL"]) severity?: string;
  @IsOptional() @IsIn(["ACTIVE", "INACTIVE", "OBSOLETE"]) status?: string;
}

class UpsertCharacteristicCodeDto {
  @IsString() @MaxLength(200) characteristicName!: string;
  @IsOptional() @IsString() @MaxLength(20) unit?: string;
  @IsOptional() @IsIn(["NUMERIC", "TEXT", "BOOLEAN"]) dataType?: string;
  @IsOptional() @IsIn(["ACTIVE", "INACTIVE", "OBSOLETE"]) status?: string;
}

interface DefectRow {
  id: string;
  company_code: string;
  code: string;
  name: string;
  category: string | null;
  severity: string;
  active: boolean;
  version: number;
  updated_at: Date;
}

interface CharacteristicRow {
  id: string;
  company_code: string;
  characteristic_code: string;
  characteristic_name: string;
  unit: string;
  data_type: string;
  status: string;
  version: number;
  updated_at: Date;
}

@Controller("quality-codes")
export class QualityCodeController {
  constructor(private readonly prisma: PrismaService) {}

  private resolveCompany(req: AuthenticatedRequest): string {
    const cc = actorContext(req).companyCode;
    return !cc || cc === "dual-mode" ? "AX" : cc;
  }

  @Get("defects")
  async listDefects(@Req() req: AuthenticatedRequest, @Query("status") status?: string) {
    const companyCode = this.resolveCompany(req);
    const rows = status
      ? await this.prisma.$queryRaw<DefectRow[]>`
          SELECT id, company_code, code, name, category, severity, active, version, updated_at
          FROM qms.defect_catalog_items
          WHERE company_code = ${companyCode} AND kind = 'DEFECT' AND active = ${status === "ACTIVE"}
          ORDER BY code ASC`
      : await this.prisma.$queryRaw<DefectRow[]>`
          SELECT id, company_code, code, name, category, severity, active, version, updated_at
          FROM qms.defect_catalog_items
          WHERE company_code = ${companyCode} AND kind = 'DEFECT'
          ORDER BY code ASC`;
    return { items: rows };
  }

  @Put("defects/:code")
  async upsertDefect(
    @Req() req: AuthenticatedRequest,
    @Param("code") rawCode: string,
    @Body() dto: UpsertDefectCodeDto,
  ) {
    const actor = actorContext(req);
    const companyCode = this.resolveCompany(req);
    const defectCode = rawCode.trim();
    const category = dto.category?.trim() || "PROCESS";
    const severity = dto.severity || "MAJOR";
    const status = dto.status || "ACTIVE";
    const active = status === "ACTIVE";
    const now = new Date();

    const saved = await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<DefectRow[]>`
        INSERT INTO qms.defect_catalog_items
          (id, company_code, kind, code, name, category, severity, active, created_by, version, created_at, updated_at)
        VALUES
          (${randomUUID()}::uuid, ${companyCode}, 'DEFECT', ${defectCode}, ${dto.defectName.trim()}, ${category}, ${severity}, ${active}, ${actor.actorId}, 1, ${now}, ${now})
        ON CONFLICT (company_code, kind, code) DO UPDATE SET
          name = EXCLUDED.name,
          category = EXCLUDED.category,
          severity = EXCLUDED.severity,
          active = EXCLUDED.active,
          version = qms.defect_catalog_items.version + 1,
          updated_at = EXCLUDED.updated_at
        RETURNING id, company_code, code, name, category, severity, active, version, updated_at
      `;

      const eventId = randomUUID();
      const eventType = "com.ax.qms.defect-code.synced.v1";
      const envelope = {
        specversion: "1.0",
        id: eventId,
        source: "urn:ax:qms",
        type: eventType,
        time: now.toISOString(),
        datacontenttype: "application/json",
        data: {
          id: row.id,
          companyCode: row.company_code,
          defectCode: row.code,
          defectName: row.name,
          category: row.category ?? "PROCESS",
          severity: row.severity,
          status: row.active ? "ACTIVE" : "INACTIVE",
          version: row.version,
        },
      };

      await tx.outbox.create({
        data: { id: eventId, type: eventType, source: envelope.source, time: now, payload: envelope },
      });

      return row;
    });

    return saved;
  }

  @Get("characteristics")
  async listCharacteristics(@Req() req: AuthenticatedRequest, @Query("status") status?: string) {
    const companyCode = this.resolveCompany(req);
    const rows = status
      ? await this.prisma.$queryRaw<CharacteristicRow[]>`
          SELECT id, company_code, characteristic_code, characteristic_name, unit, data_type, status, version, updated_at
          FROM qms.characteristic_catalog_items
          WHERE company_code = ${companyCode} AND status = ${status}
          ORDER BY characteristic_code ASC`
      : await this.prisma.$queryRaw<CharacteristicRow[]>`
          SELECT id, company_code, characteristic_code, characteristic_name, unit, data_type, status, version, updated_at
          FROM qms.characteristic_catalog_items
          WHERE company_code = ${companyCode}
          ORDER BY characteristic_code ASC`;
    return { items: rows };
  }

  @Put("characteristics/:code")
  async upsertCharacteristic(
    @Req() req: AuthenticatedRequest,
    @Param("code") rawCode: string,
    @Body() dto: UpsertCharacteristicCodeDto,
  ) {
    const companyCode = this.resolveCompany(req);
    const characteristicCode = rawCode.trim();
    const unit = dto.unit?.trim() || "EA";
    const dataType = dto.dataType || "NUMERIC";
    const status = dto.status || "ACTIVE";
    const now = new Date();

    const saved = await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<CharacteristicRow[]>`
        INSERT INTO qms.characteristic_catalog_items
          (id, company_code, characteristic_code, characteristic_name, unit, data_type, status, version, created_at, updated_at)
        VALUES
          (${randomUUID()}::uuid, ${companyCode}, ${characteristicCode}, ${dto.characteristicName.trim()}, ${unit}, ${dataType}, ${status}, 1, ${now}, ${now})
        ON CONFLICT (company_code, characteristic_code) DO UPDATE SET
          characteristic_name = EXCLUDED.characteristic_name,
          unit = EXCLUDED.unit,
          data_type = EXCLUDED.data_type,
          status = EXCLUDED.status,
          version = qms.characteristic_catalog_items.version + 1,
          updated_at = EXCLUDED.updated_at
        RETURNING id, company_code, characteristic_code, characteristic_name, unit, data_type, status, version, updated_at
      `;

      const eventId = randomUUID();
      const eventType = "com.ax.qms.characteristic-code.synced.v1";
      const envelope = {
        specversion: "1.0",
        id: eventId,
        source: "urn:ax:qms",
        type: eventType,
        time: now.toISOString(),
        datacontenttype: "application/json",
        data: {
          id: row.id,
          companyCode: row.company_code,
          characteristicCode: row.characteristic_code,
          characteristicName: row.characteristic_name,
          unit: row.unit,
          dataType: row.data_type,
          status: row.status,
          version: row.version,
        },
      };

      await tx.outbox.create({
        data: { id: eventId, type: eventType, source: envelope.source, time: now, payload: envelope },
      });

      return row;
    });

    return saved;
  }
}
