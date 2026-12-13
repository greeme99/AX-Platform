// Product API를 회사 경계와 Engineer 쓰기 권한으로 제공한다.
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from "@nestjs/common";
import { actorContext } from "../auth/actor-context";
import type { AuthenticatedRequest } from "../auth/plm-auth.guard";
import { RequireBusinessRole } from "../auth/require-business-role.decorator";
import { parseVersionHeader } from "../common/version-header";
import { CreateProductDto, ListProductsQuery, UpdateProductDto } from "./dto/product.dto";
import { CreateRevisionDto, ListRevisionsQuery } from "./dto/revision.dto";
import { ProductsService } from "./products.service";
import { RevisionsService } from "./revisions.service";

@Controller("products")
export class ProductsController {
  constructor(private readonly products: ProductsService, private readonly revisions: RevisionsService) {}

  @Get()
  list(@Req() request: AuthenticatedRequest, @Query() query: ListProductsQuery) {
    return this.products.list(actorContext(request), query);
  }

  @Post()
  @RequireBusinessRole("plm:engineer")
  create(@Req() request: AuthenticatedRequest, @Body() dto: CreateProductDto) {
    return this.products.create(dto, actorContext(request));
  }

  @Get(":id")
  get(@Req() request: AuthenticatedRequest, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.products.get(id, actorContext(request));
  }

  @Patch(":id")
  @RequireBusinessRole("plm:engineer")
  update(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Headers("if-match-version") rawVersion: string | undefined,
    @Body() dto: UpdateProductDto,
  ) {
    return this.products.update(id, parseVersionHeader(rawVersion), dto, actorContext(request));
  }

  @Get(":id/revisions")
  listRevisions(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Query() query: ListRevisionsQuery,
  ) {
    return this.revisions.list(id, actorContext(request), query);
  }

  @Post(":id/revisions")
  @RequireBusinessRole("plm:engineer")
  createRevision(
    @Req() request: AuthenticatedRequest,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body() dto: CreateRevisionDto,
  ) {
    return this.revisions.create(id, dto, actorContext(request));
  }
}
