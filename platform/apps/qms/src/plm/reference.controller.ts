// 화면 표시용 참조 조회: 사용자명 디렉터리(DEC-QMS-WEB-031)와 PLM 제품 마스터(DEC-QMS-WEB-032). 읽기 전용, QMS 역할이면 조회 가능.
import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { actorContext, RequireQmsRole } from "../auth/qms-auth";
import { PrismaService } from "../prisma/prisma";
import { PlmProductClient } from "./plm-product.client";

const ACTOR_ID = /^[A-Za-z0-9._:@-]{1,100}$/;

@Controller()
export class ReferenceController {
  constructor(private readonly prisma: PrismaService, private readonly plm: PlmProductClient) {}

  // ids=a,b,c (최대 100). 같은 회사 디렉터리에 있는 것만 돌려준다. q=이름 일부(2-64자)는 조치 담당자 선택용 검색(20건, P7).
  @Get("actors") async actors(@Req() r: AuthenticatedRequest, @Query("ids") raw?: string, @Query("q") q?: string) {
    if (q !== undefined) {
      if (typeof q !== "string") throw new BadRequestException("q must be 2-64 characters");
      const term = q.trim();
      if (term.length < 2 || term.length > 64) throw new BadRequestException("q must be 2-64 characters");
      return this.prisma.actorDirectory.findMany({ where: { companyCode: actorContext(r).companyCode, displayName: { contains: term, mode: "insensitive" } }, select: { actorId: true, displayName: true }, orderBy: { displayName: "asc" }, take: 20 });
    }
    const ids = [...new Set((raw ?? "").split(",").map((v) => v.trim()).filter(Boolean))];
    if (ids.length === 0 || ids.length > 100 || !ids.every((id) => ACTOR_ID.test(id))) throw new BadRequestException("ids must be 1-100 comma-separated actor ids");
    const actor = actorContext(r);
    return this.prisma.actorDirectory.findMany({ where: { companyCode: actor.companyCode, actorId: { in: ids } }, select: { actorId: true, displayName: true } });
  }

  @Get("plm/products") async products(@Req() r: AuthenticatedRequest, @Query("q") q?: string) {
    const term = (q ?? "").trim();
    // PLM 검색 최소 길이(2자)에 맞춘다(DEC-QP-001 §2.4).
    if (term.length < 2 || term.length > 64) throw new BadRequestException("q must be 2-64 characters");
    return this.plm.search(actorContext(r).companyCode, term);
  }

  @Get("plm/products/:id") async product(@Req() r: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    const row = await this.plm.product(actorContext(r).companyCode, id);
    if (!row) throw new NotFoundException(this.plm.enabled ? "Product not found in PLM or PLM is unavailable" : "PLM integration is not configured");
    return { id: row.id, productCode: row.productCode, productName: row.productName, status: row.status, currentRevisionId: row.currentRevisionId };
  }

  // R3: 특정 일자 유효 리비전 조회 (Platform PLM 정본 연동)
  @Get("plm/products/:id/effective-revisions") async effectiveRevisions(
    @Param("id", new ParseUUIDPipe()) id: string,
    @Query("asOf") asOf?: string,
  ) {
    const date = (asOf ?? new Date().toISOString().slice(0, 10)).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException("asOf must be YYYY-MM-DD");
    return this.plm.effectiveRevisions(id, date);
  }

  // R4: 리비전 특별특성(CC/SC/KPC) 조회 (DEC-QP-002)
  @Get("plm/revisions/:id/characteristics") async characteristics(@Param("id", new ParseUUIDPipe()) id: string) {
    return this.plm.characteristics(id);
  }

  // R5: PLM com.ax.plm.revision.released.v1 이벤트 수신 → 제품 캐시 즉시 무효화
  @Post("plm/events/revision-released")
  @HttpCode(HttpStatus.OK)
  @RequireQmsRole("qms:engineer")
  async onRevisionReleased(@Body() body: { data?: { productId?: string; revisionId?: string; revisionCode?: string } }) {
    const productId = body?.data?.productId;
    if (!productId) throw new BadRequestException("data.productId is required");
    const evicted = this.plm.invalidateProduct(productId);
    return {
      invalidated: true,
      evicted,
      productId,
      revisionId: body.data?.revisionId ?? null,
      revisionCode: body.data?.revisionCode ?? null,
    };
  }
}
