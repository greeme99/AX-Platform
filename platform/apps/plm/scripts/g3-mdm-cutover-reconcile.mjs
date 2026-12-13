// G3 MDM→PLM 원천 전환(Cutover) Dry-Run 대사(Reconciliation) 및 Freeze/Rollback 준비 점검 스크립트.
// 실행: DATABASE_URL=postgresql://... node platform/apps/plm/scripts/g3-mdm-cutover-reconcile.mjs
import { PrismaClient } from "../node_modules/.prisma-plm/client/index.js";

const prisma = new PrismaClient();
try {
  const products = await prisma.product.findMany({
    select: { id: true, companyCode: true, productCode: true, status: true, currentRevisionId: true, legacyMdmItemId: true },
  });
  const structures = await prisma.productStructure.findMany({
    select: { id: true, status: true, legacyMdmBomId: true, _count: { select: { lines: true } } },
  });
  const revisions = await prisma.itemRevision.count();
  const changes = await prisma.engineeringChange.count();
  const documents = await prisma.engineeringDocument.count();

  // MDM 테이블 존재 여부 확인 (읽기 전용 집계, 외부 FK 없음)
  let mdmItemCount = 0;
  let mdmLinkedCount = 0;
  try {
    const [{ count }] = await prisma.$queryRawUnsafe("SELECT count(*)::int AS count FROM mdm.items");
    mdmItemCount = Number(count ?? 0);
    mdmLinkedCount = products.filter((p) => Boolean(p.legacyMdmItemId)).length;
  } catch {
    mdmItemCount = -1; // mdm 스키마 미존재 환경
  }

  const unlinkedMdm = mdmItemCount >= 0 ? Math.max(0, mdmItemCount - mdmLinkedCount) : 0;
  const duplicateCodes = new Set(products.map((p) => `${p.companyCode}:${p.productCode}`)).size !== products.length;
  const report = {
    gate: "G3-MDM-TO-PLM-DRY-RUN",
    timestamp: new Date().toISOString(),
    plmCounts: {
      products: products.length,
      revisions,
      structures: structures.length,
      structureLines: structures.reduce((sum, s) => sum + s._count.lines, 0),
      engineeringChanges: changes,
      engineeringDocuments: documents,
    },
    mdmReconciliation: {
      mdmSchemaPresent: mdmItemCount >= 0,
      mdmItemCount: mdmItemCount >= 0 ? mdmItemCount : null,
      plmProductsWithLegacyMdmId: mdmLinkedCount,
      unmappedMdmItems: unlinkedMdm,
      companyCodeProductCodeUnique: !duplicateCodes,
    },
    cutoverChecklist: {
      uuidPreservationRule: "MDM Item UUID → Product.legacyMdmItemId / Product.id",
      freezeReady: !duplicateCodes,
      rollbackStrategy: "Restore MDM write-owner flag and keep PLM Outbox in shadow mode",
    },
    status: !duplicateCodes ? "READY_FOR_DRY_RUN" : "BLOCKED",
  };
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== "READY_FOR_DRY_RUN") process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
