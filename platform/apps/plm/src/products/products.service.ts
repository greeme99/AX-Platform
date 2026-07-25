// 회사 경계 안에서 Product 원본과 Lifecycle을 관리한다.
import { Injectable } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma, type Product } from "../../node_modules/.prisma-plm/client";
import type { ActorContext } from "../auth/actor-context";
import { AuditService } from "../common/audit.service";
import { jsonSnapshot } from "../common/json-snapshot";
import { ProblemException } from "../common/problem-details";
import { PrismaService } from "../prisma/prisma.service";
import type { CreateProductDto, ListProductsQuery, UpdateProductDto } from "./dto/product.dto";
import { assertProductTransition } from "./product-revision.policy";

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(context: ActorContext, query: ListProductsQuery): Promise<{ items: Product[]; page: number; size: number; total: number }> {
    const where: Prisma.ProductWhereInput = {
      companyCode: context.companyCode,
      status: query.status,
      productType: query.productType,
      ...(query.q ? {
        OR: [
          { productCode: { contains: query.q, mode: "insensitive" } },
          { productName: { contains: query.q, mode: "insensitive" } },
        ],
      } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        orderBy: { productCode: "asc" },
        skip: (query.page - 1) * query.size,
        take: query.size,
      }),
      this.prisma.product.count({ where }),
    ]);
    return { items, page: query.page, size: query.size, total };
  }

  async get(id: string, context: ActorContext): Promise<Product> {
    const product = await this.prisma.product.findFirst({ where: { id, companyCode: context.companyCode } });
    if (!product) throw this.notFound();
    return product;
  }

  async create(dto: CreateProductDto, context: ActorContext): Promise<Product> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const product = await tx.product.create({
          data: {
            id: uuidv7(),
            companyCode: context.companyCode,
            productCode: dto.productCode,
            productName: dto.productName,
            productNameEn: dto.productNameEn,
            productType: dto.productType,
            productGroup: dto.productGroup,
            baseUom: dto.baseUom,
            plantCode: dto.plantCode,
            legacyMdmItemId: dto.legacyMdmItemId,
          },
        });
        await this.audit.record({
          ...context,
          action: "PRODUCT_CREATED",
          resource: "Product",
          resourceId: product.id,
          after: jsonSnapshot(product),
        }, tx);
        return product;
      });
    } catch (error) {
      this.rethrowConflict(error, "Product Code already exists in the company");
    }
  }

  async update(id: string, version: number, dto: UpdateProductDto, context: ActorContext): Promise<Product> {
    if (Object.keys(dto).length === 0) throw this.conflict("Product update requires at least one field", 400);
    const current = await this.get(id, context);
    if (dto.status) assertProductTransition(current.status, dto.status);

    return this.prisma.$transaction(async (tx) => {
      const result = await tx.product.updateMany({
        where: { id, companyCode: context.companyCode, version },
        data: { ...dto, version: { increment: 1 }, updatedAt: new Date() },
      });
      if (result.count !== 1) throw this.conflict("Product Version conflict");
      const product = await tx.product.findUniqueOrThrow({ where: { id } });
      await this.audit.record({
        ...context,
        action: "PRODUCT_UPDATED",
        resource: "Product",
        resourceId: id,
        before: jsonSnapshot(current),
        after: jsonSnapshot(product),
      }, tx);
      return product;
    });
  }

  private notFound(): ProblemException {
    return new ProblemException({
      type: "https://ax.example/problems/product-not-found",
      title: "Product not found",
      status: 404,
    });
  }

  private conflict(detail: string, status = 409): ProblemException {
    return new ProblemException({
      type: "https://ax.example/problems/product-conflict",
      title: status === 400 ? "Invalid Product update" : "Product conflict",
      status,
      detail,
    });
  }

  private rethrowConflict(error: unknown, detail: string): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw this.conflict(detail);
    throw error;
  }
}
