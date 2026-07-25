// EBOM 상태전이·직무분리·Line 불변식을 검사한다.
import { RevisionStatus, StructureStatus } from "../../node_modules/.prisma-plm/client";
import { ProblemException } from "../common/problem-details";

interface StructureEvidence {
  status: StructureStatus;
  createdBy: string;
  submittedBy: string | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
}

function conflict(title: string, detail: string): ProblemException {
  return new ProblemException({ type: "https://ax.example/problems/structure-conflict", title, status: 409, detail });
}

function separation(detail: string): ProblemException {
  return new ProblemException({
    type: "https://ax.example/problems/separation-of-duties",
    title: "Separation of duties violation",
    status: 403,
    detail,
  });
}

export function assertParentRevisionMutable(status: RevisionStatus): void {
  if (status === RevisionStatus.RELEASED || status === RevisionStatus.SUPERSEDED || status === RevisionStatus.CANCELLED) {
    throw conflict("Parent Revision is immutable", `Structure cannot change after Parent Revision reaches ${status}`);
  }
}

export function assertStructureEditable(status: StructureStatus): void {
  if (status !== StructureStatus.DRAFT) throw conflict("Structure is immutable", `Structure in ${status} cannot be edited`);
}

export function assertStructureReviewable(structure: StructureEvidence, actorId: string): void {
  if (structure.status !== StructureStatus.IN_REVIEW) throw conflict("Structure is not reviewable", "Structure must be IN_REVIEW");
  if (!structure.submittedBy) throw conflict("Structure is not reviewable", "Submitter evidence is required");
  if (structure.reviewedAt) throw conflict("Structure already reviewed", "Review evidence is immutable");
  if (structure.createdBy === actorId || structure.submittedBy === actorId) {
    throw separation("The author or submitter cannot review the same Structure");
  }
}

export function assertStructureReleasable(
  structure: StructureEvidence,
  parentStatus: RevisionStatus,
  actorId: string,
): void {
  if (parentStatus !== RevisionStatus.IN_REVIEW) {
    throw conflict("Structure is not releasable", "Parent Revision must be IN_REVIEW");
  }
  if (structure.status !== StructureStatus.IN_REVIEW || !structure.submittedBy || !structure.reviewedBy || !structure.reviewedAt) {
    throw conflict("Structure is not releasable", "Completed Reviewer evidence is required");
  }
  if (structure.createdBy === actorId || structure.submittedBy === actorId || structure.reviewedBy === actorId) {
    throw separation("The Approver must differ from the author, submitter and Reviewer");
  }
}

export function assertStructureDates(from: Date, to?: Date | null): void {
  if (to && to < from) throw conflict("Invalid Structure effective dates", "effectiveTo must not precede effectiveFrom");
}

export function assertUniqueSequences(lines: Array<{ sequence: number }>): void {
  if (new Set(lines.map((line) => line.sequence)).size !== lines.length) {
    throw conflict("Duplicate Structure sequence", "Each Line sequence must be unique within the Structure");
  }
}

export function assertAcyclic(
  parentProductId: string,
  componentProductIds: string[],
  existingEdges: Array<{ parentProductId: string; componentProductId: string }>,
): void {
  const graph = new Map<string, Set<string>>();
  for (const edge of existingEdges) {
    const children = graph.get(edge.parentProductId) ?? new Set<string>();
    children.add(edge.componentProductId);
    graph.set(edge.parentProductId, children);
  }
  graph.set(parentProductId, new Set(componentProductIds));

  const reachesParent = (node: string, visited: Set<string>): boolean => {
    if (node === parentProductId) return true;
    if (visited.has(node)) return false;
    visited.add(node);
    return [...(graph.get(node) ?? [])].some((child) => reachesParent(child, visited));
  };
  if (componentProductIds.some((componentId) => reachesParent(componentId, new Set()))) {
    throw conflict("Cyclic Structure", "Parent Product cannot directly or indirectly contain itself");
  }
}
