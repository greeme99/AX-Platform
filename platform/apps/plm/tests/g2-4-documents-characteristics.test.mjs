// G2-4 EngineeringDocument(SoD·불변성·회사경계), QMS R4 특별특성(CC/SC/KPC), R&D NPI ECR 상관키 계약을 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import {
  CharacteristicCategory,
  DocumentStatus,
  RevisionStatus,
} from "../node_modules/.prisma-plm/client/index.js";
import { EngineeringDocumentsService } from "../dist/documents/engineering-documents.service.js";

const eng = { actorId: "eng-1", companyCode: "1000", roles: ["plm:engineer"] };
const approver = { actorId: "app-1", companyCode: "1000", roles: ["plm:approver"] };

test("EngineeringDocument release enforces SoD and immutability", async () => {
  const doc = {
    id: "019b0000-0000-7000-8000-000000000301",
    companyCode: "1000",
    documentNo: "DWG-100",
    revision: "A",
    title: "PCB Assembly Drawing",
    storageUri: "https://vault.local/dwg-100-a.pdf",
    checksum: "a".repeat(64),
    status: DocumentStatus.DRAFT,
    createdBy: "eng-1",
    version: 1,
  };
  const audits = [];
  const tx = {
    engineeringDocument: {
      updateMany: async ({ data }) => {
        Object.assign(doc, data);
        return { count: 1 };
      },
      findUniqueOrThrow: async () => doc,
    },
  };
  const service = new EngineeringDocumentsService(
    { engineeringDocument: { findFirst: async () => doc }, $transaction: async (w) => w(tx) },
    { record: async (e) => audits.push(e) },
  );

  await assert.rejects(service.release(doc.id, "self", eng), (err) => err.problem?.status === 403);
  const released = await service.release(doc.id, "approved", approver);
  assert.equal(released.status, DocumentStatus.RELEASED);
  assert.equal(audits[0].action, "ENGINEERING_DOCUMENT_RELEASED");

  await assert.rejects(service.release(doc.id, "again", approver), /immutable/);
});

test("R4 SpecialCharacteristic is editable only on DRAFT Revision", async () => {
  const created = [];
  const makeService = (status) =>
    new EngineeringDocumentsService(
      {
        itemRevision: { findFirst: async () => ({ id: "rev-1", status }) },
        $transaction: async (w) =>
          w({
            specialCharacteristic: {
              create: async ({ data }) => {
                created.push(data);
                return data;
              },
            },
          }),
      },
      { record: async () => {} },
    );

  const ok = await makeService(RevisionStatus.DRAFT).addCharacteristic(
    "rev-1",
    {
      code: "CC-01",
      name: "절연 내압",
      category: CharacteristicCategory.CC,
      nominalValue: "1500",
      lowerLimit: "1450",
      upperLimit: "1550",
      unit: "V",
      drawingRef: "DWG-100/Z2",
    },
    eng,
  );
  assert.equal(ok.code, "CC-01");
  assert.equal(created.length, 1);

  await assert.rejects(
    makeService(RevisionStatus.RELEASED).addCharacteristic(
      "rev-1",
      { code: "SC-01", name: "두께", category: CharacteristicCategory.SC },
      eng,
    ),
    /DRAFT/,
  );
});
