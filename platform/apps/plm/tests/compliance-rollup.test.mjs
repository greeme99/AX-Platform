// R1.2 RoHS/REACH EBOM 롤업 및 R1.3 EOL·공용부품 탐색 정책을 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { ComplianceStatus, LifecycleRisk } from "../node_modules/.prisma-plm/client/index.js";
import {
  ComplianceService,
  rollupComplianceStatus,
  rollupLifecycleRisk,
} from "../dist/compliance/compliance.service.js";

test("rollupComplianceStatus flags NON_COMPLIANT over UNKNOWN and COMPLIANT", () => {
  assert.equal(
    rollupComplianceStatus([ComplianceStatus.COMPLIANT, ComplianceStatus.NON_COMPLIANT]),
    ComplianceStatus.NON_COMPLIANT,
  );
  assert.equal(
    rollupComplianceStatus([ComplianceStatus.COMPLIANT, ComplianceStatus.UNKNOWN]),
    ComplianceStatus.UNKNOWN,
  );
  assert.equal(
    rollupComplianceStatus([ComplianceStatus.COMPLIANT, ComplianceStatus.EXEMPT]),
    ComplianceStatus.COMPLIANT,
  );
  assert.equal(rollupComplianceStatus([ComplianceStatus.EXEMPT]), ComplianceStatus.EXEMPT);
});

test("rollupLifecycleRisk escalates EOL > LTB > NRND > ACTIVE", () => {
  assert.equal(rollupLifecycleRisk([LifecycleRisk.ACTIVE, LifecycleRisk.EOL]), LifecycleRisk.EOL);
  assert.equal(rollupLifecycleRisk([LifecycleRisk.ACTIVE, LifecycleRisk.LTB, LifecycleRisk.NRND]), LifecycleRisk.LTB);
  assert.equal(rollupLifecycleRisk([LifecycleRisk.ACTIVE, LifecycleRisk.NRND]), LifecycleRisk.NRND);
  assert.equal(rollupLifecycleRisk([LifecycleRisk.ACTIVE]), LifecycleRisk.ACTIVE);
});

test("rollupForRevision flags NON_COMPLIANT and EOL child components", async () => {
  const service = new ComplianceService(
    {
      itemRevision: { findFirst: async () => ({ id: "rev-1", productId: "p-top", product: { companyCode: "1000" } }) },
      productStructure: {
        findMany: async () => [{ lines: [{ componentProductId: "p-c1" }, { componentProductId: "p-c2" }] }],
      },
      partCompliance: {
        findMany: async () => [
          { productId: "p-top", rohsStatus: ComplianceStatus.COMPLIANT, reachStatus: ComplianceStatus.COMPLIANT, lifecycleRisk: LifecycleRisk.ACTIVE },
          { productId: "p-c1", rohsStatus: ComplianceStatus.NON_COMPLIANT, reachStatus: ComplianceStatus.COMPLIANT, lifecycleRisk: LifecycleRisk.EOL, replacementProductId: "p-alt" },
          { productId: "p-c2", rohsStatus: ComplianceStatus.COMPLIANT, reachStatus: ComplianceStatus.COMPLIANT, lifecycleRisk: LifecycleRisk.ACTIVE },
        ],
      },
    },
    { record: async () => {} },
  );

  const report = await service.rollupForRevision("rev-1", {
    actorId: "viewer-1",
    companyCode: "1000",
    roles: ["plm:viewer"],
  });
  assert.equal(report.componentCount, 2);
  assert.equal(report.overallRohs, ComplianceStatus.NON_COMPLIANT);
  assert.equal(report.overallLifecycleRisk, LifecycleRisk.EOL);
  assert.equal(report.flaggedComponents.length, 1);
  assert.equal(report.flaggedComponents[0].productId, "p-c1");
  assert.equal(report.flaggedComponents[0].replacementProductId, "p-alt");
});
