// 승인된 OpenAPI 34개 Operation을 CRM 영업·서비스 Aggregate에 연결한다.
import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { actorContext, type AuthenticatedRequest, RequireCrmRole } from "../auth/crm-auth";
import { AssignServiceRequestDto, ChangeOpportunityStageDto, ChangeServiceRequestStatusDto, CloseCustomerClaimDto, ConvertLeadDto, CreateContactDto, CreateCustomerClaimDto, CreateInteractionDto, CreateLeadDto, CreateOpportunityDto, CreateServiceRequestDto, QualifyLeadDto, RejectInsightDto, RequestHandoffDto, ResolveServiceRequestDto, UpdateContactDto, UpdateLeadDto, UpdateOpportunityDto } from "./crm.dto";
import { CrmService } from "./crm.service";

@Controller()
export class CrmController {
  constructor(private readonly crm: CrmService) {}
  private actor(request: AuthenticatedRequest) { return actorContext(request); }
  private page(raw?: string) { const value = Number(raw ?? 1); return Number.isInteger(value) && value > 0 ? value : 1; }
  private size(raw?: string) { const value = Number(raw ?? 50); return Number.isInteger(value) && value > 0 ? Math.min(value, 100) : 50; }

  @Get("leads") listLeads(@Req() r: AuthenticatedRequest, @Query("status") status?: string, @Query("page") page?: string, @Query("size") size?: string) { return this.crm.listLeads(this.actor(r), status, this.page(page), this.size(size)); }
  @Post("leads") @RequireCrmRole("crm:sales-representative", "crm:sales-manager") createLead(@Req() r: AuthenticatedRequest, @Body() d: CreateLeadDto) { return this.crm.createLead(this.actor(r), d); }
  @Get("leads/:id") getLead(@Req() r: AuthenticatedRequest, @Param("id") id: string) { return this.crm.getLead(this.actor(r), id); }
  @Patch("leads/:id") @RequireCrmRole("crm:sales-representative", "crm:sales-manager") updateLead(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: UpdateLeadDto) { return this.crm.updateLead(this.actor(r), id, v, d); }
  @Post("leads/:id/qualify") @RequireCrmRole("crm:sales-representative", "crm:sales-manager") qualifyLead(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: QualifyLeadDto) { return this.crm.qualifyLead(this.actor(r), id, v, d); }
  @Post("leads/:id/convert") @RequireCrmRole("crm:sales-representative", "crm:sales-manager") convertLead(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: ConvertLeadDto) { return this.crm.convertLead(this.actor(r), id, v, d); }

  @Get("opportunities") listOpportunities(@Req() r: AuthenticatedRequest, @Query("status") status?: string, @Query("erpCustomerId") customer?: string, @Query("page") page?: string, @Query("size") size?: string) { return this.crm.listOpportunities(this.actor(r), status, customer, this.page(page), this.size(size)); }
  @Post("opportunities") @RequireCrmRole("crm:sales-representative", "crm:sales-manager") createOpportunity(@Req() r: AuthenticatedRequest, @Body() d: CreateOpportunityDto) { return this.crm.createOpportunity(this.actor(r), d); }
  @Get("opportunities/:id") getOpportunity(@Req() r: AuthenticatedRequest, @Param("id") id: string) { return this.crm.getOpportunity(this.actor(r), id); }
  @Patch("opportunities/:id") @RequireCrmRole("crm:sales-representative", "crm:sales-manager") updateOpportunity(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: UpdateOpportunityDto) { return this.crm.updateOpportunity(this.actor(r), id, v, d); }
  @Post("opportunities/:id/stage") @RequireCrmRole("crm:sales-manager") changeOpportunityStage(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: ChangeOpportunityStageDto) { return this.crm.changeOpportunityStage(this.actor(r), id, v, d); }
  @Post("opportunities/:id/handoff") @RequireCrmRole("crm:sales-manager") handoff(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: RequestHandoffDto) { return this.crm.requestHandoff(this.actor(r), id, v, d); }

  @Get("contacts") listContacts(@Req() r: AuthenticatedRequest, @Query("erpCustomerId") customer?: string, @Query("page") page?: string, @Query("size") size?: string) { return this.crm.listContacts(this.actor(r), customer, this.page(page), this.size(size)); }
  @Post("contacts") @RequireCrmRole("crm:sales-representative", "crm:sales-manager", "crm:service-agent", "crm:service-manager") createContact(@Req() r: AuthenticatedRequest, @Body() d: CreateContactDto) { return this.crm.createContact(this.actor(r), d); }
  @Get("contacts/:id") getContact(@Req() r: AuthenticatedRequest, @Param("id") id: string) { return this.crm.getContact(this.actor(r), id); }
  @Patch("contacts/:id") @RequireCrmRole("crm:sales-representative", "crm:sales-manager", "crm:service-agent", "crm:service-manager") updateContact(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: UpdateContactDto) { return this.crm.updateContact(this.actor(r), id, v, d); }

  @Get("interactions") listInteractions(@Req() r: AuthenticatedRequest, @Query("contactId") contact?: string, @Query("erpCustomerId") customer?: string) { return this.crm.listInteractions(this.actor(r), contact, customer); }
  @Post("interactions") @RequireCrmRole("crm:sales-representative", "crm:sales-manager", "crm:service-agent", "crm:service-manager") createInteraction(@Req() r: AuthenticatedRequest, @Body() d: CreateInteractionDto) { return this.crm.createInteraction(this.actor(r), d); }
  @Get("accounts/:erpCustomerId/timeline") timeline(@Req() r: AuthenticatedRequest, @Param("erpCustomerId") customer: string) { return this.crm.timeline(this.actor(r), customer); }

  @Get("service-requests") listRequests(@Req() r: AuthenticatedRequest, @Query("status") status?: string, @Query("erpCustomerId") customer?: string) { return this.crm.listServiceRequests(this.actor(r), status, customer); }
  @Post("service-requests") @RequireCrmRole("crm:service-agent", "crm:service-manager") createRequest(@Req() r: AuthenticatedRequest, @Body() d: CreateServiceRequestDto) { return this.crm.createServiceRequest(this.actor(r), d); }
  @Get("service-requests/:id") getRequest(@Req() r: AuthenticatedRequest, @Param("id") id: string) { return this.crm.getServiceRequest(this.actor(r), id); }
  @Post("service-requests/:id/assign") @RequireCrmRole("crm:service-agent", "crm:service-manager") assignRequest(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: AssignServiceRequestDto) { return this.crm.assignServiceRequest(this.actor(r), id, v, d); }
  @Post("service-requests/:id/status") @RequireCrmRole("crm:service-agent", "crm:service-manager") changeRequestStatus(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: ChangeServiceRequestStatusDto) { return this.crm.changeServiceStatus(this.actor(r), id, v, d); }
  @Post("service-requests/:id/resolve") @RequireCrmRole("crm:service-agent", "crm:service-manager") resolveRequest(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: ResolveServiceRequestDto) { return this.crm.resolveServiceRequest(this.actor(r), id, v, d); }
  @Post("service-requests/:id/close") @RequireCrmRole("crm:service-manager") closeRequest(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string) { return this.crm.closeServiceRequest(this.actor(r), id, v); }

  @Get("customer-claims") listClaims(@Req() r: AuthenticatedRequest, @Query("status") status?: string, @Query("erpCustomerId") customer?: string) { return this.crm.listClaims(this.actor(r), status, customer); }
  @Post("customer-claims") @RequireCrmRole("crm:service-agent", "crm:service-manager") createClaim(@Req() r: AuthenticatedRequest, @Body() d: CreateCustomerClaimDto) { return this.crm.createClaim(this.actor(r), d); }
  @Get("customer-claims/:id") getClaim(@Req() r: AuthenticatedRequest, @Param("id") id: string) { return this.crm.getClaim(this.actor(r), id); }
  @Post("customer-claims/:id/refer-to-qms") @RequireCrmRole("crm:service-manager", "crm:quality-liaison") referClaim(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string) { return this.crm.referClaim(this.actor(r), id, v); }
  @Post("customer-claims/:id/close") @RequireCrmRole("crm:service-manager") closeClaim(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: CloseCustomerClaimDto) { return this.crm.closeClaim(this.actor(r), id, v, d); }

  @Get("insights") listInsights(@Req() r: AuthenticatedRequest, @Query("status") status?: string) { return this.crm.listInsights(this.actor(r), status); }
  @Post("insights/:id/accept") acceptInsight(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string) { return this.crm.decideInsight(this.actor(r), id, v, "ACCEPTED"); }
  @Post("insights/:id/reject") rejectInsight(@Req() r: AuthenticatedRequest, @Param("id") id: string, @Headers("if-match-version") v: string, @Body() d: RejectInsightDto) { return this.crm.decideInsight(this.actor(r), id, v, "REJECTED", d); }
}
