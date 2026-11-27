// RDM(R&D Hub) 설계 승인·설계변경 이벤트를 PLM에 멱등 수신해 신규 Product(DRAFT) 후보를 등록한다.
import { createHash } from "node:crypto";
import { BadRequestException, Body, Controller, HttpCode, Post } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Public } from "../auth/public.decorator";
import { PrismaService } from "../prisma/prisma.service";

export const RDM_DESIGN_APPROVED = "com.ax.rdm.design.approved.v1";

interface RdmApprovedEvent {
  specversion?: string;
  id?: string;
  source?: string;
  type?: string;
  time?: string;
  data?: {
    approvalId?: string;
    documentId?: string;
    projectCode?: string;
    title?: string;
    companyCode?: string;
    approvedBy?: string;
  };
}

@Controller("internal/events")
export class RdmIntegrationController {
  constructor(private readonly prisma: PrismaService) {}

  @Public()
  @Post("rdm-approved")
  @HttpCode(200)
  async onRdmApproved(@Body() event: RdmApprovedEvent) {
    if (!event?.id || !event?.type || !event?.data) {
      throw new BadRequestException("CloudEvent 필수 필드가 없습니다.");
    }
    if (event.type !== RDM_DESIGN_APPROVED) {
      return { status: "IGNORED", eventId: event.id, type: event.type };
    }

    const existing = await this.prisma.processedEvent.findUnique({ where: { eventId: event.id } });
    if (existing) {
      return { status: "DUPLICATE", eventId: event.id };
    }

    const companyCode = event.data.companyCode ?? "1000";
    const rawCode = event.data.projectCode ?? `RDM-${String(event.data.documentId ?? event.id).slice(0, 8).toUpperCase()}`;
    const productCode = rawCode.slice(0, 50);
    const productName = (event.data.title ?? `R&D 이관 설계 (${productCode})`).slice(0, 200);
    const payloadHash = createHash("sha256").update(JSON.stringify(event.data)).digest("hex");

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.processedEvent.create({
        data: {
          eventId: event.id!,
          eventType: event.type!,
          eventSource: event.source ?? "/domains/rdm",
          businessKey: productCode,
          payloadHash,
        },
      });

      const found = await tx.product.findFirst({ where: { companyCode, productCode } });
      if (found) {
        return { productId: found.id, productCode: found.productCode, created: false };
      }

      const product = await tx.product.create({
        data: {
          id: uuidv7(),
          companyCode,
          productCode,
          productName,
          productType: "PRODUCT",
          baseUom: "EA",
          status: "DRAFT",
        },
      });
      return { productId: product.id, productCode: product.productCode, created: true };
    });

    return { status: "APPLIED", eventId: event.id, ...result };
  }
}
