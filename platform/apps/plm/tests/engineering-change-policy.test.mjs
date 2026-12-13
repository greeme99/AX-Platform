// G2-3 ECR·ECO 상태전이, 영향대상·Action 전제조건, 직무분리(SoD) 정책을 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { ChangeActionStatus, ChangeStatus, ChangeType } from "../node_modules/.prisma-plm/client/index.js";
import {
  assertActionModifiable,
  assertChangeApprovable,
  assertChangeRejectable,
  assertChangeSubmittable,
  assertConvertibleToEco,
  assertEcoCompletable,
  assertEcoStartable,
  assertImpactModifiable,
} from "../dist/changes/engineering-change.policy.js";

test("submit requires DRAFT and parentEcrId for ECO", () => {
  assert.doesNotThrow(() =>
    assertChangeSubmittable({ type: ChangeType.ECR, status: ChangeStatus.DRAFT, parentEcrId: null }),
  );
  assert.throws(
    () => assertChangeSubmittable({ type: ChangeType.ECR, status: ChangeStatus.SUBMITTED, parentEcrId: null }),
    /cannot be submitted/,
  );
  assert.throws(
    () => assertChangeSubmittable({ type: ChangeType.ECO, status: ChangeStatus.DRAFT, parentEcrId: null }),
    /parentEcrId/,
  );
  assert.doesNotThrow(() =>
    assertChangeSubmittable({ type: ChangeType.ECO, status: ChangeStatus.DRAFT, parentEcrId: "ecr-1" }),
  );
});

test("impact and action modification respect change type and status", () => {
  assert.doesNotThrow(() => assertImpactModifiable({ type: ChangeType.ECR, status: ChangeStatus.SUBMITTED }));
  assert.throws(() => assertImpactModifiable({ type: ChangeType.ECR, status: ChangeStatus.APPROVED }), /Cannot add impact/);
  assert.throws(() => assertActionModifiable({ type: ChangeType.ECR, status: ChangeStatus.DRAFT }), /only be managed on an ECO/);
  assert.doesNotThrow(() => assertActionModifiable({ type: ChangeType.ECO, status: ChangeStatus.IN_IMPLEMENTATION }));
  assert.throws(() => assertActionModifiable({ type: ChangeType.ECO, status: ChangeStatus.COMPLETED }), /Cannot modify actions/);
});

test("approval and rejection enforce SoD and ECR/ECO prerequisites", () => {
  const ecr = {
    type: ChangeType.ECR,
    status: ChangeStatus.IMPACT_ANALYSIS,
    requestedBy: "eng-1",
    submittedBy: "eng-2",
    parentEcrId: null,
    impacts: [{ id: "imp-1" }],
    actions: [],
  };
  assert.throws(() => assertChangeApprovable(ecr, "eng-1"), /cannot approve/);
  assert.throws(() => assertChangeApprovable(ecr, "eng-2"), /cannot approve/);
  assert.throws(() => assertChangeApprovable({ ...ecr, impacts: [] }, "approver-1"), /at least one impact/);
  assert.doesNotThrow(() => assertChangeApprovable(ecr, "approver-1"));
  assert.throws(() => assertChangeRejectable(ecr, "eng-1"), /cannot reject/);
  assert.doesNotThrow(() => assertChangeRejectable(ecr, "approver-1"));

  const eco = {
    type: ChangeType.ECO,
    status: ChangeStatus.SUBMITTED,
    requestedBy: "eng-1",
    submittedBy: "eng-1",
    parentEcrId: "ecr-1",
    impacts: [{ id: "imp-1" }],
    actions: [{ id: "act-1" }],
  };
  assert.throws(() => assertChangeApprovable({ ...eco, actions: [] }, "approver-1"), /at least one action/);
  assert.doesNotThrow(() => assertChangeApprovable(eco, "approver-1"));
});

test("conversion, start and completion enforce workflow and action completion", () => {
  assert.doesNotThrow(() => assertConvertibleToEco({ type: ChangeType.ECR, status: ChangeStatus.APPROVED }));
  assert.throws(() => assertConvertibleToEco({ type: ChangeType.ECR, status: ChangeStatus.DRAFT }), /APPROVED ECR/);
  assert.doesNotThrow(() => assertEcoStartable({ type: ChangeType.ECO, status: ChangeStatus.APPROVED }));
  assert.throws(() => assertEcoStartable({ type: ChangeType.ECR, status: ChangeStatus.APPROVED }), /APPROVED ECO/);

  const eco = {
    type: ChangeType.ECO,
    status: ChangeStatus.IN_IMPLEMENTATION,
    requestedBy: "eng-1",
    submittedBy: "eng-2",
    actions: [
      { status: ChangeActionStatus.COMPLETED },
      { status: ChangeActionStatus.CANCELLED },
    ],
  };
  assert.doesNotThrow(() => assertEcoCompletable(eco, "approver-1"));
  assert.throws(() => assertEcoCompletable(eco, "eng-1"), /cannot complete/);
  assert.throws(
    () =>
      assertEcoCompletable(
        { ...eco, actions: [{ status: ChangeActionStatus.IN_PROGRESS }] },
        "approver-1",
      ),
    /must be COMPLETED/,
  );
});
