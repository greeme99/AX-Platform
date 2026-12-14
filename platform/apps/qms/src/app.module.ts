// AX-QMS 공통 인프라와 Quality-to-Resolution 수직기능을 구성한다.
import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { QmsAuthGuard } from "./auth/qms-auth";
import { ArchiveRelay } from "./common/archive-relay.service";
import { OutboxRelay } from "./common/outbox-relay.service";
import { IdempotencyInterceptor, PlatformService, ProblemDetailsFilter } from "./common/platform";
import { AssistantController } from "./assistant/assistant.controller";
import { AssistantService } from "./assistant/assistant.service";
import { AuditController } from "./audit/audit.controller";
import { AuditService } from "./audit/audit.service";
import { NotificationController } from "./notification/notification.controller";
import { NotificationRelay } from "./notification/notification.relay";
import { NotificationService } from "./notification/notification.service";
import { QualityPlanController } from "./qualityplan/qualityplan.controller";
import { QualityPlanService } from "./qualityplan/qualityplan.service";
import { ReliabilityController } from "./reliability/reliability.controller";
import { ReliabilityService } from "./reliability/reliability.service";
import { TrainingController } from "./training/training.controller";
import { TrainingService } from "./training/training.service";
import { TrainingAlertService } from "./training/training-alert.service";
import { InternalAuditPlanController } from "./internal-audit/internal-audit.controller";
import { InternalAuditPlanService } from "./internal-audit/internal-audit.service";
import { TrainingExamService } from "./training/training-exam.service";
import { TrainingSessionService } from "./training/training-session.service";
import { ChangeController } from "./change/change.controller";
import { ChangeService } from "./change/change.service";
import { CopqController } from "./copq/copq.controller";
import { CopqService } from "./copq/copq.service";
import { CustomerController } from "./customer/customer.controller";
import { CustomerService } from "./customer/customer.service";
import { CustomerPortalController } from "./customer/customer-portal.controller";
import { CustomerPortalService } from "./customer/customer-portal.service";
import { InquiryService } from "./customer/inquiry.service";
import { ClosureService } from "./customer/closure.service";
import { SlaAlertService } from "./customer/sla-alert.service";
import { SupplierController } from "./supplier/supplier.controller";
import { ScarEvidenceService } from "./complaint/scar-evidence.service";
import { PortalController } from "./portal/portal.controller";
import { PortalService } from "./portal/portal.service";
import { CertificateService } from "./supplier/certificate.service";
import { SupplierMessageRelay } from "./supplier/message.relay";
import { SupplierMessageService } from "./supplier/message.service";
import { NoticeService } from "./supplier/notice.service";
import { SupplierService } from "./supplier/supplier.service";
import { SupplierAuditService } from "./supplier/sqa.service";
import { SupplierPpapService } from "./supplier/ppap-submission.service";
import { ApqpController } from "./apqp/apqp.controller";
import { ApqpService } from "./apqp/apqp.service";
import { PpapService } from "./apqp/ppap.service";
import { ComplaintController } from "./complaint/complaint.controller";
import { ComplaintService } from "./complaint/complaint.service";
import { DefectController } from "./defect/defect.controller";
import { DefectService } from "./defect/defect.service";
import { DocumentController } from "./document/document.controller";
import { DocumentService } from "./document/document.service";
import { DocumentStorage } from "./document/document.storage";
import { GenealogyController } from "./genealogy/genealogy.controller";
import { GenealogyService } from "./genealogy/genealogy.service";
import { HealthController } from "./health.controller";
import { QmsEventsController } from "./integration/qms-events.controller";
import { PrismaModule } from "./prisma/prisma";
import { PlmProductClient } from "./plm/plm-product.client";
import { ReferenceController } from "./plm/reference.controller";
import { QualityController } from "./quality/quality.controller";
import { QualityCodeController } from "./quality/quality-code.controller";
import { QualityService } from "./quality/quality.service";
import { SpcController } from "./spc/spc.controller";
import { MetrologyController } from "./metrology/metrology.controller";
import { MetrologyService } from "./metrology/metrology.service";
import { SamplingController } from "./sampling/sampling.controller";
import { SamplingService } from "./sampling/sampling.service";
import { SpcService } from "./spc/spc.service";

@Module({
  imports: [PrismaModule], controllers: [HealthController, QualityController, QualityCodeController, QmsEventsController, GenealogyController, DocumentController, DefectController, SpcController, SamplingController, MetrologyController, ComplaintController, AuditController, QualityPlanController, AssistantController, NotificationController, ReferenceController, ReliabilityController, TrainingController, InternalAuditPlanController, ChangeController, CopqController, ApqpController, SupplierController, CustomerController, CustomerPortalController, PortalController],
  providers: [ArchiveRelay, OutboxRelay, PlatformService, QualityService, GenealogyService, DocumentService, DocumentStorage, DefectService, SpcService, SamplingService, MetrologyService, ComplaintService, AuditService, QualityPlanService, AssistantService, NotificationService, NotificationRelay, ReliabilityService, TrainingService, TrainingSessionService, TrainingExamService, TrainingAlertService, InternalAuditPlanService, ChangeService, CopqService, ApqpService, PpapService, SupplierService, CustomerService, CustomerPortalService, InquiryService, ClosureService, SlaAlertService, CertificateService, NoticeService, SupplierAuditService, SupplierPpapService, SupplierMessageService, SupplierMessageRelay, PortalService, ScarEvidenceService, PlmProductClient, { provide: APP_GUARD, useClass: QmsAuthGuard }, { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor }, { provide: APP_FILTER, useClass: ProblemDetailsFilter }],
})
export class AppModule {}
