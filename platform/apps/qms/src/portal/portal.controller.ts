// 협력사 포털 Operation(DEC-QMS-WEB-049-3). 별도 realm 토큰만 받는다(@PortalOnly). 협력사 코드는 토큰의 supplier_code 클레임.
import { Controller, Get, Req } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/qms-auth";
import { PortalOnly, portalSupplier } from "../auth/qms-auth";
import { PortalService } from "./portal.service";

@Controller("portal")
@PortalOnly()
export class PortalController {
  constructor(private readonly portal: PortalService) {}

  @Get("supplier") profile(@Req() r: AuthenticatedRequest) { return this.portal.profile(portalSupplier(r)); }
  @Get("certificates") certificates(@Req() r: AuthenticatedRequest) { return this.portal.certificates(portalSupplier(r)); }
}
