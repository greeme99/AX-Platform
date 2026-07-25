// Lead-to-Order와 Service-to-Resolution 수직기능을 CRM 원본 경계에서 수행한다.
import { Injectable } from "@nestjs/common";
import { v7 as uuidv7 } from "uuid";
import { Prisma } from "../../node_modules/.prisma-crm/client";
import type { ActorContext } from "../auth/crm-auth";
import { PlatformService, parseVersion, problem } from "../common/platform";
import { loadAppConfig } from "../config/app-config";
import { PrismaService } from "../prisma/prisma";
import type { AssignServiceRequestDto, ChangeOpportunityStageDto, ChangeServiceRequestStatusDto, CloseCustomerClaimDto, ConvertLeadDto, CreateContactDto, CreateCustomerClaimDto, CreateInteractionDto, CreateLeadDto, CreateOpportunityDto, CreateServiceRequestDto, QualifyLeadDto, RejectInsightDto, RequestHandoffDto, ResolveServiceRequestDto, UpdateContactDto, UpdateLeadDto, UpdateOpportunityDto } from "./crm.dto";
import { assertHandoff, canTransition, CLAIM_TRANSITIONS, insightDecisionStatus, LEAD_TRANSITIONS, OPPORTUNITY_TRANSITIONS, SERVICE_TRANSITIONS, slaHours } from "./crm.policy";

@Injectable()
export class CrmService {
  private readonly config = loadAppConfig();
  constructor(private readonly prisma: PrismaService, private readonly platform: PlatformService) {}

  private async lead(actor: ActorContext, id: string) {
    const row = await this.prisma.lead.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw problem(404, "Lead not found"); return row;
  }
  private async contact(actor: ActorContext, id: string) {
    const row = await this.prisma.contact.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw problem(404, "Contact not found"); return row;
  }
  private async opportunity(actor: ActorContext, id: string) {
    const row = await this.prisma.opportunity.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw problem(404, "Opportunity not found"); return row;
  }
  private async request(actor: ActorContext, id: string) {
    const row = await this.prisma.serviceRequest.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw problem(404, "Service Request not found"); return row;
  }
  private async claim(actor: ActorContext, id: string) {
    const row = await this.prisma.customerClaim.findFirst({ where: { id, companyCode: actor.companyCode } });
    if (!row) throw problem(404, "Customer Claim not found"); return row;
  }

  async listLeads(actor: ActorContext, status?: string, page = 1, size = 50) {
    const where = { companyCode: actor.companyCode, ...(status ? { status: status as never } : {}) };
    const [items, total] = await Promise.all([this.prisma.lead.findMany({ where, skip: (page - 1) * size, take: size, orderBy: { createdAt: "desc" } }), this.prisma.lead.count({ where })]);
    return { items, page, size, total };
  }
  getLead(actor: ActorContext, id: string) { return this.lead(actor, id); }
  async createLead(actor: ActorContext, dto: CreateLeadDto) {
    const id = uuidv7();
    const duplicate = await this.prisma.lead.findFirst({ where: { companyCode: actor.companyCode, status: { in: ["NEW", "QUALIFYING", "QUALIFIED"] }, OR: [{ prospectName: { equals: dto.prospectName, mode: "insensitive" } }, ...(dto.email ? [{ email: { equals: dto.email, mode: "insensitive" as const } }] : [])] } });
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.lead.create({ data: { id, companyCode: actor.companyCode, prospectName: dto.prospectName, contactName: dto.contactName, email: dto.email, phone: dto.phone, source: dto.source, ownerId: actor.actorId } });
      await this.platform.audit(actor, "LEAD_CREATED", "Lead", id, undefined, tx);
      if (duplicate && this.config.aiMode === "mock") await tx.insight.create({ data: { id: uuidv7(), companyCode: actor.companyCode, insightType: "DUPLICATE_LEAD", subjectType: "Lead", subjectId: id, inputReferences: [{ leadId: duplicate.id }], content: `기존 Lead ${duplicate.id}와 중복 가능성이 있습니다.`, confidence: "0.8000", modelVersion: "crm-mock-1" } });
      return row;
    });
  }
  async updateLead(actor: ActorContext, id: string, rawVersion: string, dto: UpdateLeadDto) {
    const current = await this.lead(actor, id); const version = parseVersion(rawVersion);
    if (["CONVERTED", "DISQUALIFIED"].includes(current.status)) throw problem(409, "Terminal Lead is immutable");
    const updated = await this.prisma.lead.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { ...dto, version: { increment: 1 } } });
    if (updated.count !== 1) throw problem(409, "Lead version conflict");
    await this.platform.audit(actor, "LEAD_UPDATED", "Lead", id); return this.lead(actor, id);
  }
  async qualifyLead(actor: ActorContext, id: string, rawVersion: string, dto: QualifyLeadDto) {
    const current = await this.lead(actor, id); const version = parseVersion(rawVersion);
    const next = dto.decision === "START" ? "QUALIFYING" : dto.decision === "QUALIFY" ? "QUALIFIED" : "DISQUALIFIED";
    if (!canTransition(LEAD_TRANSITIONS, current.status, next)) throw problem(409, "Invalid Lead transition", `${current.status} -> ${next}`);
    if (next === "DISQUALIFIED" && !dto.reason) throw problem(400, "Disqualification reason required");
    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.lead.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { status: next, disqualifyReason: next === "DISQUALIFIED" ? dto.reason : null, version: { increment: 1 } } });
      if (changed.count !== 1) throw problem(409, "Lead version conflict");
      await this.platform.audit(actor, `LEAD_${next}`, "Lead", id, dto.reason, tx);
      if (next === "QUALIFIED") await this.platform.event("com.ax.crm.lead.qualified.v1", { leadId: id, prospectName: current.prospectName, qualifiedAt: new Date().toISOString(), companyCode: actor.companyCode }, tx);
      return tx.lead.findUniqueOrThrow({ where: { id } });
    });
  }
  async convertLead(actor: ActorContext, id: string, rawVersion: string, dto: ConvertLeadDto) {
    const current = await this.lead(actor, id); const version = parseVersion(rawVersion);
    if (!canTransition(LEAD_TRANSITIONS, current.status, "CONVERTED")) throw problem(409, "Only QUALIFIED Lead can be converted");
    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.lead.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { status: "CONVERTED", convertedAt: new Date(), version: { increment: 1 } } });
      if (changed.count !== 1) throw problem(409, "Lead version conflict");
      const contact = await tx.contact.create({ data: { id: uuidv7(), companyCode: actor.companyCode, sourceLeadId: id, erpCustomerId: dto.erpCustomerId, fullName: current.contactName ?? current.prospectName, email: current.email, phone: current.phone, ownerId: actor.actorId } });
      const opportunity = await tx.opportunity.create({ data: { id: uuidv7(), companyCode: actor.companyCode, sourceLeadId: id, contactId: contact.id, erpCustomerId: dto.erpCustomerId, name: dto.opportunityName, expectedAmount: dto.expectedAmount ?? "0", currency: dto.currency.toUpperCase(), expectedCloseDate: dto.expectedCloseDate ? new Date(dto.expectedCloseDate) : null, ownerId: actor.actorId } });
      await this.platform.audit(actor, "LEAD_CONVERTED", "Lead", id, undefined, tx);
      return { lead: await tx.lead.findUniqueOrThrow({ where: { id } }), contact, opportunity };
    });
  }

  async listContacts(actor: ActorContext, erpCustomerId?: string, page = 1, size = 50) { return this.prisma.contact.findMany({ where: { companyCode: actor.companyCode, erpCustomerId }, skip: (page - 1) * size, take: size, orderBy: { fullName: "asc" } }); }
  getContact(actor: ActorContext, id: string) { return this.contact(actor, id); }
  async createContact(actor: ActorContext, dto: CreateContactDto) {
    const id = uuidv7(); const row = await this.prisma.contact.create({ data: { id, companyCode: actor.companyCode, erpCustomerId: dto.erpCustomerId, fullName: dto.fullName, email: dto.email, phone: dto.phone, preferredChannel: dto.preferredChannel, consentStatus: dto.consentStatus, ownerId: actor.actorId } });
    await this.platform.audit(actor, "CONTACT_CREATED", "Contact", id); return row;
  }
  async updateContact(actor: ActorContext, id: string, rawVersion: string, dto: UpdateContactDto) {
    await this.contact(actor, id); const version = parseVersion(rawVersion);
    const changed = await this.prisma.contact.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { ...dto, version: { increment: 1 } } });
    if (changed.count !== 1) throw problem(409, "Contact version conflict");
    await this.platform.audit(actor, "CONTACT_UPDATED", "Contact", id); return this.contact(actor, id);
  }

  async listOpportunities(actor: ActorContext, status?: string, erpCustomerId?: string, page = 1, size = 50) {
    const where = { companyCode: actor.companyCode, ...(status ? { status: status as never } : {}), ...(erpCustomerId ? { erpCustomerId } : {}) };
    const [items, total] = await Promise.all([this.prisma.opportunity.findMany({ where, skip: (page - 1) * size, take: size, orderBy: { updatedAt: "desc" } }), this.prisma.opportunity.count({ where })]);
    return { items, page, size, total };
  }
  getOpportunity(actor: ActorContext, id: string) { return this.opportunity(actor, id); }
  async createOpportunity(actor: ActorContext, dto: CreateOpportunityDto) {
    if (dto.contactId) await this.contact(actor, dto.contactId);
    const id = uuidv7(); const row = await this.prisma.opportunity.create({ data: { id, companyCode: actor.companyCode, erpCustomerId: dto.erpCustomerId, contactId: dto.contactId, name: dto.name, expectedAmount: dto.expectedAmount ?? "0", currency: dto.currency.toUpperCase(), expectedCloseDate: dto.expectedCloseDate ? new Date(dto.expectedCloseDate) : null, ownerId: actor.actorId } });
    await this.platform.audit(actor, "OPPORTUNITY_CREATED", "Opportunity", id); return row;
  }
  async updateOpportunity(actor: ActorContext, id: string, rawVersion: string, dto: UpdateOpportunityDto) {
    const current = await this.opportunity(actor, id); const version = parseVersion(rawVersion);
    if (current.status !== "OPEN") throw problem(409, "Closed Opportunity is immutable");
    if (dto.contactId) await this.contact(actor, dto.contactId);
    const data: Prisma.OpportunityUpdateManyMutationInput = { ...dto, currency: dto.currency?.toUpperCase(), expectedCloseDate: dto.expectedCloseDate ? new Date(dto.expectedCloseDate) : undefined, version: { increment: 1 } };
    const changed = await this.prisma.opportunity.updateMany({ where: { id, companyCode: actor.companyCode, version }, data });
    if (changed.count !== 1) throw problem(409, "Opportunity version conflict");
    await this.platform.audit(actor, "OPPORTUNITY_UPDATED", "Opportunity", id); return this.opportunity(actor, id);
  }
  async changeOpportunityStage(actor: ActorContext, id: string, rawVersion: string, dto: ChangeOpportunityStageDto) {
    const current = await this.opportunity(actor, id); const version = parseVersion(rawVersion);
    if (!canTransition(OPPORTUNITY_TRANSITIONS, current.stage, dto.stage)) throw problem(409, "Invalid Opportunity transition", `${current.stage} -> ${dto.stage}`);
    if (dto.stage === "LOST" && !dto.reason) throw problem(400, "Lost reason required");
    const status = dto.stage === "WON" ? "WON" : dto.stage === "LOST" ? "LOST" : "OPEN";
    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.opportunity.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { stage: dto.stage, status, closeReason: dto.reason, probability: dto.stage === "WON" ? 100 : dto.stage === "LOST" ? 0 : current.probability, version: { increment: 1 } } });
      if (changed.count !== 1) throw problem(409, "Opportunity version conflict");
      await this.platform.audit(actor, `OPPORTUNITY_${dto.stage}`, "Opportunity", id, dto.reason, tx);
      if (dto.stage === "WON") await this.platform.event("com.ax.crm.opportunity.won.v1", { opportunityId: id, erpCustomerId: current.erpCustomerId, expectedAmount: current.expectedAmount.toString(), currency: current.currency, wonAt: new Date().toISOString(), companyCode: actor.companyCode }, tx);
      return tx.opportunity.findUniqueOrThrow({ where: { id } });
    });
  }
  async requestHandoff(actor: ActorContext, id: string, rawVersion: string, dto: RequestHandoffDto) {
    const current = await this.opportunity(actor, id); const version = parseVersion(rawVersion); const error = assertHandoff(current.stage, current.erpCustomerId, current.handoffStatus);
    if (error) throw problem(409, "ERP Handoff blocked", error);
    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.opportunity.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { handoffStatus: "PENDING", version: { increment: 1 } } });
      if (changed.count !== 1) throw problem(409, "Opportunity version conflict");
      const handoff = await tx.externalHandoff.create({ data: { id: uuidv7(), companyCode: actor.companyCode, opportunityId: id, handoffType: dto.handoffType, correlationId: uuidv7() } });
      await this.platform.audit(actor, "ERP_HANDOFF_REQUESTED", "Opportunity", id, dto.note, tx);
      await this.platform.event("com.ax.crm.erp-handoff.requested.v1", { handoffId: handoff.id, opportunityId: id, erpCustomerId: current.erpCustomerId!, handoffType: dto.handoffType, requestedAt: handoff.requestedAt.toISOString(), companyCode: actor.companyCode }, tx);
      return handoff;
    });
  }

  async listInteractions(actor: ActorContext, contactId?: string, erpCustomerId?: string) { return this.prisma.interaction.findMany({ where: { companyCode: actor.companyCode, contactId, erpCustomerId }, orderBy: { occurredAt: "desc" }, take: 100 }); }
  async createInteraction(actor: ActorContext, dto: CreateInteractionDto) {
    if (!dto.contactId && !dto.erpCustomerId && !dto.opportunityId) throw problem(400, "Interaction reference required");
    if (dto.contactId) await this.contact(actor, dto.contactId); if (dto.opportunityId) await this.opportunity(actor, dto.opportunityId);
    const id = uuidv7(); return this.prisma.$transaction(async (tx) => {
      const row = await tx.interaction.create({ data: { id, companyCode: actor.companyCode, erpCustomerId: dto.erpCustomerId, contactId: dto.contactId, opportunityId: dto.opportunityId, channel: dto.channel, subject: dto.subject, content: dto.content ?? "", occurredAt: new Date(dto.occurredAt), createdBy: actor.actorId } });
      if (dto.erpCustomerId) await tx.timelineEntry.create({ data: { id: uuidv7(), dedupKey: `CRM:Interaction:${id}`, companyCode: actor.companyCode, erpCustomerId: dto.erpCustomerId, sourceSystem: "CRM", sourceType: "Interaction", sourceId: id, occurredAt: row.occurredAt, summary: `${dto.channel}: ${dto.subject}` } });
      await this.platform.audit(actor, "INTERACTION_RECORDED", "Interaction", id, undefined, tx);
      await this.platform.event("com.ax.crm.interaction.recorded.v1", { interactionId: id, erpCustomerId: dto.erpCustomerId, contactId: dto.contactId, opportunityId: dto.opportunityId, channel: dto.channel, occurredAt: row.occurredAt.toISOString(), companyCode: actor.companyCode }, tx);
      if (this.config.aiMode === "mock") {
        await tx.insight.createMany({ data: [
          { id: uuidv7(), companyCode: actor.companyCode, insightType: "INTERACTION_SUMMARY", subjectType: "Interaction", subjectId: id, inputReferences: [{ interactionId: id }], content: `${dto.channel} 접점에서 ${dto.subject} 주제를 다뤘습니다.`, confidence: "0.7000", modelVersion: "crm-mock-1" },
          { id: uuidv7(), companyCode: actor.companyCode, insightType: "NEXT_ACTION", subjectType: "Interaction", subjectId: id, inputReferences: [{ interactionId: id }], content: "담당자가 다음 후속 행동과 기한을 검토하세요.", confidence: "0.5000", modelVersion: "crm-mock-1" },
        ] });
      }
      return row;
    });
  }

  async listServiceRequests(actor: ActorContext, status?: string, erpCustomerId?: string) { return this.prisma.serviceRequest.findMany({ where: { companyCode: actor.companyCode, ...(status ? { status: status as never } : {}), erpCustomerId }, orderBy: [{ priority: "desc" }, { createdAt: "asc" }], take: 100 }); }
  getServiceRequest(actor: ActorContext, id: string) { return this.request(actor, id); }
  async createServiceRequest(actor: ActorContext, dto: CreateServiceRequestDto) {
    if (dto.contactId) await this.contact(actor, dto.contactId); const [response, resolution] = slaHours(dto.priority); const now = Date.now(); const id = uuidv7();
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.serviceRequest.create({ data: { id, companyCode: actor.companyCode, erpCustomerId: dto.erpCustomerId, contactId: dto.contactId, title: dto.title, description: dto.description, priority: dto.priority, responseDueAt: new Date(now + response * 3_600_000), resolutionDueAt: new Date(now + resolution * 3_600_000) } });
      await tx.slaEvent.create({ data: { id: uuidv7(), serviceRequestId: id, eventType: "SLA_ASSIGNED", detail: { priority: dto.priority, responseHours: response, resolutionHours: resolution } } });
      await this.platform.audit(actor, "SERVICE_REQUEST_OPENED", "ServiceRequest", id, undefined, tx);
      await this.platform.event("com.ax.crm.service-request.opened.v1", { serviceRequestId: id, erpCustomerId: dto.erpCustomerId, priority: dto.priority, openedAt: row.createdAt.toISOString(), companyCode: actor.companyCode }, tx);
      return row;
    });
  }
  async assignServiceRequest(actor: ActorContext, id: string, rawVersion: string, dto: AssignServiceRequestDto) {
    const current = await this.request(actor, id); const version = parseVersion(rawVersion);
    if (!canTransition(SERVICE_TRANSITIONS, current.status, "TRIAGED")) throw problem(409, "Only NEW request can be assigned");
    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.serviceRequest.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { status: "TRIAGED", queue: dto.queue, assigneeId: dto.assigneeId, version: { increment: 1 } } });
      if (changed.count !== 1) throw problem(409, "Service Request version conflict");
      await tx.slaEvent.create({ data: { id: uuidv7(), serviceRequestId: id, eventType: "ASSIGNED", detail: { queue: dto.queue, assigneeId: dto.assigneeId, actorId: actor.actorId } } });
      await this.platform.audit(actor, "SERVICE_REQUEST_ASSIGNED", "ServiceRequest", id, undefined, tx); return tx.serviceRequest.findUniqueOrThrow({ where: { id } });
    });
  }
  async changeServiceStatus(actor: ActorContext, id: string, rawVersion: string, dto: ChangeServiceRequestStatusDto) {
    const current = await this.request(actor, id); const version = parseVersion(rawVersion);
    if (!canTransition(SERVICE_TRANSITIONS, current.status, dto.status)) throw problem(409, "Invalid Service Request transition", `${current.status} -> ${dto.status}`);
    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.serviceRequest.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { status: dto.status, version: { increment: 1 } } });
      if (changed.count !== 1) throw problem(409, "Service Request version conflict");
      await tx.slaEvent.create({ data: { id: uuidv7(), serviceRequestId: id, eventType: dto.status, detail: { actorId: actor.actorId, reason: dto.reason ?? null } } });
      await this.platform.audit(actor, `SERVICE_REQUEST_${dto.status}`, "ServiceRequest", id, dto.reason, tx); return tx.serviceRequest.findUniqueOrThrow({ where: { id } });
    });
  }
  async resolveServiceRequest(actor: ActorContext, id: string, rawVersion: string, dto: ResolveServiceRequestDto) {
    const current = await this.request(actor, id); const version = parseVersion(rawVersion);
    if (!canTransition(SERVICE_TRANSITIONS, current.status, "RESOLVED")) throw problem(409, "Service Request cannot be resolved from current status");
    return this.prisma.$transaction(async (tx) => {
      const now = new Date(); const changed = await tx.serviceRequest.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { status: "RESOLVED", resolutionCode: dto.resolutionCode, resolutionNote: dto.resolutionNote, resolvedAt: now, version: { increment: 1 } } });
      if (changed.count !== 1) throw problem(409, "Service Request version conflict");
      await this.platform.audit(actor, "SERVICE_REQUEST_RESOLVED", "ServiceRequest", id, undefined, tx);
      await this.platform.event("com.ax.crm.service-request.resolved.v1", { serviceRequestId: id, resolutionCode: dto.resolutionCode, resolvedAt: now.toISOString(), companyCode: actor.companyCode }, tx);
      return tx.serviceRequest.findUniqueOrThrow({ where: { id } });
    });
  }
  async closeServiceRequest(actor: ActorContext, id: string, rawVersion: string) {
    const current = await this.request(actor, id); const version = parseVersion(rawVersion);
    if (!canTransition(SERVICE_TRANSITIONS, current.status, "CLOSED")) throw problem(409, "Only RESOLVED request can be closed");
    const changed = await this.prisma.serviceRequest.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { status: "CLOSED", closedAt: new Date(), version: { increment: 1 } } });
    if (changed.count !== 1) throw problem(409, "Service Request version conflict");
    await this.platform.audit(actor, "SERVICE_REQUEST_CLOSED", "ServiceRequest", id); return this.request(actor, id);
  }

  async listClaims(actor: ActorContext, status?: string, erpCustomerId?: string) { return this.prisma.customerClaim.findMany({ where: { companyCode: actor.companyCode, ...(status ? { status: status as never } : {}), erpCustomerId }, orderBy: { createdAt: "desc" }, take: 100 }); }
  getClaim(actor: ActorContext, id: string) { return this.claim(actor, id); }
  async createClaim(actor: ActorContext, dto: CreateCustomerClaimDto) {
    if (dto.contactId) await this.contact(actor, dto.contactId); const id = uuidv7();
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.customerClaim.create({ data: { id, companyCode: actor.companyCode, erpCustomerId: dto.erpCustomerId, contactId: dto.contactId, productId: dto.productId, title: dto.title, description: dto.description, severity: dto.severity } });
      await this.platform.audit(actor, "CUSTOMER_CLAIM_RECEIVED", "CustomerClaim", id, undefined, tx);
      await this.platform.event("com.ax.crm.customer-claim.received.v1", { claimId: id, erpCustomerId: dto.erpCustomerId, productId: dto.productId, severity: dto.severity, receivedAt: row.createdAt.toISOString(), companyCode: actor.companyCode }, tx);
      return row;
    });
  }
  async referClaim(actor: ActorContext, id: string, rawVersion: string) {
    const current = await this.claim(actor, id); const version = parseVersion(rawVersion);
    if (!canTransition(CLAIM_TRANSITIONS, current.status, "REFERRED_TO_QMS")) throw problem(409, "Claim cannot be referred from current status");
    return this.prisma.$transaction(async (tx) => {
      const qmsCorrelationId = uuidv7(); const changed = await tx.customerClaim.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { status: "REFERRED_TO_QMS", qmsCorrelationId, customerCommunicationStatus: "IN_PROGRESS", version: { increment: 1 } } });
      if (changed.count !== 1) throw problem(409, "Customer Claim version conflict");
      await this.platform.audit(actor, "CUSTOMER_CLAIM_REFERRED", "CustomerClaim", id, undefined, tx);
      await this.platform.event("com.ax.crm.customer-claim.referred.v1", { claimId: id, qmsCorrelationId, referredAt: new Date().toISOString(), companyCode: actor.companyCode }, tx);
      return tx.customerClaim.findUniqueOrThrow({ where: { id } });
    });
  }
  async closeClaim(actor: ActorContext, id: string, rawVersion: string, dto: CloseCustomerClaimDto) {
    const current = await this.claim(actor, id); const version = parseVersion(rawVersion);
    if (!canTransition(CLAIM_TRANSITIONS, current.status, "CLOSED")) throw problem(409, "QMS response must be ready before Claim closure");
    return this.prisma.$transaction(async (tx) => {
      const now = new Date(); const changed = await tx.customerClaim.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { status: "CLOSED", customerResponse: dto.customerResponse, customerCommunicationStatus: "SENT", closedAt: now, version: { increment: 1 } } });
      if (changed.count !== 1) throw problem(409, "Customer Claim version conflict");
      await this.platform.audit(actor, "CUSTOMER_CLAIM_CLOSED", "CustomerClaim", id, undefined, tx);
      await this.platform.event("com.ax.crm.customer-claim.closed.v1", { claimId: id, qmsCaseId: current.qmsCaseId, closedAt: now.toISOString(), companyCode: actor.companyCode }, tx);
      return tx.customerClaim.findUniqueOrThrow({ where: { id } });
    });
  }

  timeline(actor: ActorContext, erpCustomerId: string) { return this.prisma.timelineEntry.findMany({ where: { companyCode: actor.companyCode, erpCustomerId }, orderBy: { occurredAt: "desc" }, take: 200 }); }
  listInsights(actor: ActorContext, status?: string) { return this.prisma.insight.findMany({ where: { companyCode: actor.companyCode, ...(status ? { status: status as never } : {}) }, orderBy: { generatedAt: "desc" }, take: 100 }); }
  async decideInsight(actor: ActorContext, id: string, rawVersion: string, next: "ACCEPTED" | "REJECTED", dto?: RejectInsightDto) {
    const current = await this.prisma.insight.findFirst({ where: { id, companyCode: actor.companyCode } }); const version = parseVersion(rawVersion);
    if (!current) throw problem(404, "Insight not found"); if (!insightDecisionStatus(current.status, next)) throw problem(409, "Insight already decided");
    const changed = await this.prisma.insight.updateMany({ where: { id, companyCode: actor.companyCode, version }, data: { status: next, reviewedBy: actor.actorId, reviewReason: dto?.reason, reviewedAt: new Date(), version: { increment: 1 } } });
    if (changed.count !== 1) throw problem(409, "Insight version conflict");
    await this.platform.audit(actor, `INSIGHT_${next}`, "Insight", id, dto?.reason); return this.prisma.insight.findUniqueOrThrow({ where: { id } });
  }
}
