// EBOM 상태전이·직무분리·순환 불변식을 실행 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { RevisionStatus, StructureStatus } from "../node_modules/.prisma-plm/client/index.js";
import {
  assertAcyclic,
  assertParentRevisionMutable,
  assertStructureDates,
  assertStructureEditable,
  assertStructureReleasable,
  assertStructureReviewable,
  assertUniqueSequences,
} from "../dist/structures/product-structure.policy.js";

test("allows Structure changes only before Parent Revision Release", () => {
  assert.doesNotThrow(() => assertParentRevisionMutable(RevisionStatus.DRAFT));
  assert.doesNotThrow(() => assertParentRevisionMutable(RevisionStatus.IN_REVIEW));
  assert.throws(() => assertParentRevisionMutable(RevisionStatus.RELEASED), /cannot change/);
  assert.doesNotThrow(() => assertStructureEditable(StructureStatus.DRAFT));
  assert.throws(() => assertStructureEditable(StructureStatus.RELEASED), /cannot be edited/);
});

test("separates Structure author, submitter, Reviewer and Approver", () => {
  const submitted = {
    status: StructureStatus.IN_REVIEW,
    createdBy: "author-1",
    submittedBy: "submitter-1",
    reviewedBy: null,
    reviewedAt: null,
  };
  assert.throws(() => assertStructureReviewable(submitted, "author-1"), /author or submitter cannot review/);
  assert.throws(() => assertStructureReviewable(submitted, "submitter-1"), /author or submitter cannot review/);
  assert.doesNotThrow(() => assertStructureReviewable(submitted, "reviewer-1"));

  const reviewed = { ...submitted, reviewedBy: "reviewer-1", reviewedAt: new Date() };
  assert.throws(() => assertStructureReleasable(reviewed, RevisionStatus.DRAFT, "approver-1"), /Parent Revision/);
  assert.throws(() => assertStructureReleasable(reviewed, RevisionStatus.IN_REVIEW, "reviewer-1"), /Approver must differ/);
  assert.doesNotThrow(() => assertStructureReleasable(reviewed, RevisionStatus.IN_REVIEW, "approver-1"));
});

test("blocks duplicate sequences, backwards dates and direct or indirect cycles", () => {
  assert.throws(() => assertUniqueSequences([{ sequence: 10 }, { sequence: 10 }]), /unique/);
  assert.throws(() => assertStructureDates(new Date("2026-07-19"), new Date("2026-07-18")), /must not precede/);
  assert.throws(() => assertAcyclic("A", ["A"], []), /directly or indirectly/);
  assert.throws(() => assertAcyclic("A", ["B"], [
    { parentProductId: "B", componentProductId: "C" },
    { parentProductId: "C", componentProductId: "A" },
  ]), /directly or indirectly/);
  assert.doesNotThrow(() => assertAcyclic("A", ["B"], [{ parentProductId: "B", componentProductId: "C" }]));
});
