// 협력사 포털 업로드 정책(DEC-QMS-WEB-049-4). 순수 함수: DB·파일 접근 없음.
import { UnprocessableEntityException } from "@nestjs/common";

// 포털이 받는 형식은 PDF·이미지·xlsx만(문서관리 허용 형식의 부분집합). 시그니처 검사는 document.policy가 한다.
export const PORTAL_EXTENSIONS = ["pdf", "png", "jpg", "jpeg", "xlsx"] as const;
export const PORTAL_MAX_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_SCAR = 20;
export const MAX_ATTACHMENTS_PER_COMPLAINT = 10;
export const MAX_OPEN_PORTAL_COMPLAINTS = 100; // 고객당 열린 포털 불만 상한

export function assertPortalExtension(ext: string) {
  if (!(PORTAL_EXTENSIONS as readonly string[]).includes(ext)) throw new UnprocessableEntityException(`Portal accepts only ${PORTAL_EXTENSIONS.join(", ")} files`);
}

// 저장 경로는 내용 해시로 정한다(원본 파일명 미사용, 다른 SCAR·회사와 섞이지 않음).
export function scarAttachmentKey(companyCode: string, scarId: string, contentSha256: string): string {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(companyCode) || !/^[0-9a-f-]{36}$/i.test(scarId) || !/^[0-9a-f]{64}$/.test(contentSha256)) throw new UnprocessableEntityException("Invalid storage key");
  return `${companyCode}/scar/${scarId}/${contentSha256}.bin`;
}

export function complaintAttachmentKey(companyCode: string, complaintId: string, contentSha256: string): string {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(companyCode) || !/^[0-9a-f-]{36}$/i.test(complaintId) || !/^[0-9a-f]{64}$/.test(contentSha256)) throw new UnprocessableEntityException("Invalid storage key");
  return `${companyCode}/complaint/${complaintId}/${contentSha256}.bin`;
}
