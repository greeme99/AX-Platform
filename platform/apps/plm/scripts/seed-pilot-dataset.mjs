// 16순위 현업 파일럿(UAT)용 샘플 데이터 멱등 시드 스크립트 (제품·리비전·EBOM·ECR·특별특성·RoHS/EOL).
// 실행: DATABASE_URL=postgresql://... node platform/apps/plm/scripts/seed-pilot-dataset.mjs
import { v7 as uuidv7 } from "uuid";
import {
  ComplianceStatus,
  LifecycleRisk,
  PrismaClient,
  ProductStatus,
  ProductType,
  RevisionStatus,
} from "../node_modules/.prisma-plm/client/index.js";

const prisma = new PrismaClient();
const COMPANY = process.env.PILOT_COMPANY_CODE ?? "1000";

async function ensureProduct(code, name, type, group) {
  const existing = await prisma.product.findUnique({
    where: { companyCode_productCode: { companyCode: COMPANY, productCode: code } },
  });
  if (existing) return existing;
  return prisma.product.create({
    data: {
      id: uuidv7(),
      companyCode: COMPANY,
      productCode: code,
      productName: name,
      productType: type,
      productGroup: group,
      baseUom: "EA",
      status: ProductStatus.ACTIVE,
    },
  });
}

try {
  const top = await ensureProduct("PILOT-CTRL-100", "파일럿 스마트 제어기", ProductType.PRODUCT, "PCB-CTRL");
  const mcu = await ensureProduct("PILOT-MCU-32", "32-bit ARM MCU", ProductType.COMPONENT, "IC-MCU");
  const mcuAlt = await ensureProduct("PILOT-MCU-32-ALT", "32-bit ARM MCU (대체품)", ProductType.COMPONENT, "IC-MCU");

  await prisma.partCompliance.upsert({
    where: { productId: mcu.id },
    create: {
      id: uuidv7(),
      companyCode: COMPANY,
      productId: mcu.id,
      rohsStatus: ComplianceStatus.COMPLIANT,
      reachStatus: ComplianceStatus.COMPLIANT,
      certificateRef: "CERT-ROHS-2026-001",
      lifecycleRisk: LifecycleRisk.NRND,
      replacementProductId: mcuAlt.id,
      updatedBy: "pilot-seeder",
    },
    update: {},
  });

  await prisma.partCompliance.upsert({
    where: { productId: mcuAlt.id },
    create: {
      id: uuidv7(),
      companyCode: COMPANY,
      productId: mcuAlt.id,
      rohsStatus: ComplianceStatus.COMPLIANT,
      reachStatus: ComplianceStatus.COMPLIANT,
      certificateRef: "CERT-ROHS-2026-002",
      lifecycleRisk: LifecycleRisk.ACTIVE,
      updatedBy: "pilot-seeder",
    },
    update: {},
  });

  const rev = await prisma.itemRevision.upsert({
    where: { productId_revisionCode: { productId: top.id, revisionCode: "A" } },
    create: {
      id: uuidv7(),
      productId: top.id,
      revisionCode: "A",
      spec: "파일럿 기준선 사양 (24V DC, IP65)",
      drawingNo: "DWG-PILOT-100-A",
      status: RevisionStatus.RELEASED,
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
      createdBy: "plm.engineer",
      submittedBy: "plm.engineer",
      reviewedBy: "plm.reviewer",
      reviewedAt: new Date(),
      releasedBy: "plm.approver",
      releasedAt: new Date(),
    },
    update: {},
  });

  await prisma.product.update({ where: { id: top.id }, data: { currentRevisionId: rev.id } });
  console.log(JSON.stringify({ status: "SEEDED", company: COMPANY, products: [top.productCode, mcu.productCode, mcuAlt.productCode], revisionId: rev.id }));
} finally {
  await prisma.$disconnect();
}
