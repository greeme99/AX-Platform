// Product Lifecycle과 Revision 직무분리 정책을 실행 검증한다.
import assert from "node:assert/strict";
import test from "node:test";
import { ProductStatus, RevisionStatus } from "../node_modules/.prisma-plm/client/index.js";
import {
  assertEffectiveDates,
  assertProductTransition,
  assertRevisionEditable,
  assertRevisionReleasable,
  assertRevisionReviewable,
} from "../dist/products/product-revision.policy.js";

test("allows only approved Product transitions including G2-3 OBSOLETE from ACTIVE or INACTIVE", () => {
  assert.doesNotThrow(() => assertProductTransition(ProductStatus.DRAFT, ProductStatus.ACTIVE));
  assert.doesNotThrow(() => assertProductTransition(ProductStatus.ACTIVE, ProductStatus.INACTIVE));
  assert.doesNotThrow(() => assertProductTransition(ProductStatus.INACTIVE, ProductStatus.ACTIVE));
  assert.doesNotThrow(() => assertProductTransition(ProductStatus.ACTIVE, ProductStatus.OBSOLETE));
  assert.doesNotThrow(() => assertProductTransition(ProductStatus.INACTIVE, ProductStatus.OBSOLETE));
  assert.throws(() => assertProductTransition(ProductStatus.DRAFT, ProductStatus.INACTIVE), /cannot transition/);
  assert.throws(() => assertProductTransition(ProductStatus.DRAFT, ProductStatus.OBSOLETE), /cannot transition/);
  assert.throws(() => assertProductTransition(ProductStatus.OBSOLETE, ProductStatus.ACTIVE), /cannot transition/);
});

test("released Revision is immutable", () => {
  assert.doesNotThrow(() => assertRevisionEditable(RevisionStatus.DRAFT));
  assert.throws(() => assertRevisionEditable(RevisionStatus.RELEASED), /cannot be edited/);
});

test("author and submitter cannot review while reviewer cannot approve", () => {
  const base = { status: RevisionStatus.IN_REVIEW, createdBy: "author-1", submittedBy: "engineer-1", reviewedAt: null };
  assert.throws(() => assertRevisionReviewable(base, "author-1"), /author or submitter cannot review/);
  assert.throws(() => assertRevisionReviewable(base, "engineer-1"), /author or submitter cannot review/);
  assert.doesNotThrow(() => assertRevisionReviewable(base, "reviewer-1"));

  const reviewed = {
    ...base,
    effectiveFrom: new Date("2026-07-18T00:00:00.000Z"),
    reviewedBy: "reviewer-1",
    reviewedAt: new Date(),
  };
  assert.throws(() => assertRevisionReleasable(reviewed, "reviewer-1"), /Approver must differ/);
  assert.throws(() => assertRevisionReleasable(reviewed, "author-1"), /Approver must differ/);
  assert.doesNotThrow(() => assertRevisionReleasable(reviewed, "approver-1"));
});

test("review and Release require submitter evidence", () => {
  const missingSubmitter = {
    status: RevisionStatus.IN_REVIEW,
    createdBy: "author-1",
    submittedBy: null,
    reviewedBy: "reviewer-1",
    reviewedAt: new Date(),
    effectiveFrom: new Date("2026-07-18"),
  };
  assert.throws(() => assertRevisionReviewable({ ...missingSubmitter, reviewedAt: null }, "reviewer-1"), /Submitter evidence/);
  assert.throws(() => assertRevisionReleasable(missingSubmitter, "approver-1"), /Reviewer evidence/);
});

test("effective date range cannot run backwards", () => {
  assert.doesNotThrow(() => assertEffectiveDates(new Date("2026-07-18"), new Date("2026-07-19")));
  assert.throws(() => assertEffectiveDates(new Date("2026-07-19"), new Date("2026-07-18")), /must not precede/);
});
