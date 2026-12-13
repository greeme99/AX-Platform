// ECR·ECO 상태전이, 영향대상·Action 완료, 직무분리(SoD) 불변식을 검증한다.
import {
  ChangeActionStatus,
  ChangeStatus,
  ChangeType,
  type ChangeAction,
  type EngineeringChange,
} from "../../node_modules/.prisma-plm/client";
import { ProblemException } from "../common/problem-details";

function conflict(title: string, detail: string): ProblemException {
  return new ProblemException({
    type: "https://ax.example/problems/change-state-conflict",
    title,
    status: 409,
    detail,
  });
}

function sodViolation(detail: string): ProblemException {
  return new ProblemException({
    type: "https://ax.example/problems/separation-of-duties",
    title: "Separation of duties violation",
    status: 403,
    detail,
  });
}

export function assertChangeSubmittable(change: Pick<EngineeringChange, "type" | "status" | "parentEcrId">): void {
  if (change.status !== ChangeStatus.DRAFT) {
    throw conflict("Change is not submittable", `Change in ${change.status} cannot be submitted`);
  }
  if (change.type === ChangeType.ECO && !change.parentEcrId) {
    throw conflict("Approved ECR is required", "ECO requires an approved parentEcrId before submission");
  }
}

export function assertImpactModifiable(change: Pick<EngineeringChange, "type" | "status">): void {
  const allowed =
    change.type === ChangeType.ECR
      ? change.status === ChangeStatus.DRAFT ||
        change.status === ChangeStatus.SUBMITTED ||
        change.status === ChangeStatus.IMPACT_ANALYSIS
      : change.status === ChangeStatus.DRAFT;
  if (!allowed) {
    throw conflict("Impact cannot be modified", `Cannot add impact to ${change.type} in ${change.status}`);
  }
}

export function assertActionModifiable(change: Pick<EngineeringChange, "type" | "status">): void {
  if (change.type !== ChangeType.ECO) {
    throw conflict("Actions are restricted to ECO", "Implementation actions can only be managed on an ECO");
  }
  const allowed =
    change.status === ChangeStatus.DRAFT ||
    change.status === ChangeStatus.SUBMITTED ||
    change.status === ChangeStatus.APPROVED ||
    change.status === ChangeStatus.IN_IMPLEMENTATION;
  if (!allowed) {
    throw conflict("Action cannot be modified", `Cannot modify actions on ECO in ${change.status}`);
  }
}

export function assertChangeApprovable(
  change: Pick<EngineeringChange, "type" | "status" | "requestedBy" | "submittedBy" | "parentEcrId"> & {
    impacts: { id: string }[];
    actions: { id: string }[];
  },
  actorId: string,
): void {
  if (change.requestedBy === actorId || change.submittedBy === actorId) {
    throw sodViolation("The requester or submitter cannot approve the same Engineering Change");
  }
  if (change.type === ChangeType.ECR) {
    if (change.status !== ChangeStatus.SUBMITTED && change.status !== ChangeStatus.IMPACT_ANALYSIS) {
      throw conflict("ECR is not approvable", `ECR in ${change.status} cannot be approved`);
    }
    if (change.impacts.length === 0) {
      throw conflict("Impact analysis required", "ECR requires at least one impact snapshot before approval");
    }
    return;
  }
  if (change.status !== ChangeStatus.SUBMITTED) {
    throw conflict("ECO is not approvable", `ECO in ${change.status} cannot be approved`);
  }
  if (!change.parentEcrId) {
    throw conflict("Approved ECR is required", "ECO cannot be approved without an approved parent ECR");
  }
  if (change.actions.length === 0) {
    throw conflict("Implementation actions required", "ECO requires at least one action before approval");
  }
}

export function assertChangeRejectable(
  change: Pick<EngineeringChange, "type" | "status" | "requestedBy" | "submittedBy">,
  actorId: string,
): void {
  if (change.requestedBy === actorId || change.submittedBy === actorId) {
    throw sodViolation("The requester or submitter cannot reject the same Engineering Change");
  }
  const allowed =
    change.type === ChangeType.ECR
      ? change.status === ChangeStatus.SUBMITTED || change.status === ChangeStatus.IMPACT_ANALYSIS
      : change.status === ChangeStatus.SUBMITTED;
  if (!allowed) {
    throw conflict("Change is not rejectable", `${change.type} in ${change.status} cannot be rejected`);
  }
}

export function assertConvertibleToEco(change: Pick<EngineeringChange, "type" | "status">): void {
  if (change.type !== ChangeType.ECR || change.status !== ChangeStatus.APPROVED) {
    throw conflict("Change cannot be converted to ECO", "Only an APPROVED ECR can be converted to an ECO");
  }
}

export function assertEcoStartable(change: Pick<EngineeringChange, "type" | "status">): void {
  if (change.type !== ChangeType.ECO || change.status !== ChangeStatus.APPROVED) {
    throw conflict("ECO cannot be started", "Only an APPROVED ECO can start implementation");
  }
}

export function assertEcoCompletable(
  change: Pick<EngineeringChange, "type" | "status" | "requestedBy" | "submittedBy"> & {
    actions: Pick<ChangeAction, "status">[];
  },
  actorId: string,
): void {
  if (change.type !== ChangeType.ECO || change.status !== ChangeStatus.IN_IMPLEMENTATION) {
    throw conflict("ECO is not completable", "Only an ECO in IN_IMPLEMENTATION can be completed");
  }
  if (change.requestedBy === actorId || change.submittedBy === actorId) {
    throw sodViolation("The requester or submitter cannot complete the same ECO");
  }
  const activeActions = change.actions.filter((action) => action.status !== ChangeActionStatus.CANCELLED);
  if (activeActions.length === 0) {
    throw conflict("Required actions missing", "ECO requires at least one completed action");
  }
  if (activeActions.some((action) => action.status !== ChangeActionStatus.COMPLETED)) {
    throw conflict("Pending actions remain", "All non-cancelled ECO actions must be COMPLETED before completion");
  }
}
