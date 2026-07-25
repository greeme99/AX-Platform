// 승인된 Product Lifecycle과 Revision 상태전이 불변식을 검사한다.
import { ProductStatus, RevisionStatus, type ItemRevision } from "../../node_modules/.prisma-plm/client";
import { ProblemException } from "../common/problem-details";

function conflict(title: string, detail: string): ProblemException {
  return new ProblemException({ type: "https://ax.example/problems/plm-state-conflict", title, status: 409, detail });
}

export function assertProductTransition(current: ProductStatus, next: ProductStatus): void {
  if (current === next) return;
  if (next === ProductStatus.OBSOLETE) {
    throw conflict("Product transition blocked", "OBSOLETE is disabled until G2-3 reference checks are available");
  }
  const allowed =
    (current === ProductStatus.DRAFT && next === ProductStatus.ACTIVE) ||
    (current === ProductStatus.ACTIVE && next === ProductStatus.INACTIVE) ||
    (current === ProductStatus.INACTIVE && next === ProductStatus.ACTIVE);
  if (!allowed) throw conflict("Invalid Product transition", `${current} cannot transition to ${next}`);
}

export function assertRevisionEditable(status: RevisionStatus): void {
  if (status !== RevisionStatus.DRAFT) throw conflict("Revision is immutable", `Revision in ${status} cannot be edited`);
}

export function assertRevisionReviewable(
  revision: Pick<ItemRevision, "status" | "createdBy" | "submittedBy" | "reviewedAt">,
  actorId: string,
): void {
  if (revision.status !== RevisionStatus.IN_REVIEW) throw conflict("Revision is not reviewable", "Revision must be IN_REVIEW");
  if (!revision.submittedBy) throw conflict("Revision is not reviewable", "Submitter evidence is required");
  if (revision.reviewedAt) throw conflict("Revision already reviewed", "Review evidence is immutable");
  if (revision.createdBy === actorId || revision.submittedBy === actorId) {
    throw new ProblemException({
      type: "https://ax.example/problems/separation-of-duties",
      title: "Separation of duties violation",
      status: 403,
      detail: "The author or submitter cannot review the same Revision",
    });
  }
}

export function assertRevisionReleasable(
  revision: Pick<ItemRevision, "status" | "effectiveFrom" | "createdBy" | "submittedBy" | "reviewedBy" | "reviewedAt">,
  actorId: string,
): void {
  if (revision.status !== RevisionStatus.IN_REVIEW || !revision.submittedBy || !revision.reviewedAt || !revision.reviewedBy) {
    throw conflict("Revision is not releasable", "Completed Reviewer evidence is required");
  }
  if (!revision.effectiveFrom) throw conflict("Revision is not releasable", "effectiveFrom is required before Release");
  if (revision.createdBy === actorId || revision.submittedBy === actorId || revision.reviewedBy === actorId) {
    throw new ProblemException({
      type: "https://ax.example/problems/separation-of-duties",
      title: "Separation of duties violation",
      status: 403,
      detail: "The Approver must differ from the author, submitter and Reviewer",
    });
  }
}

export function assertEffectiveDates(from?: Date | null, to?: Date | null): void {
  if (from && to && to < from) throw conflict("Invalid effective dates", "effectiveTo must not precede effectiveFrom");
}
