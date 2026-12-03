// 통제문서 개정의 상태전이·3자 직무분리·파일 허용 규칙·발효본 노출 범위를 순수 함수로 고정한다.
import { ConflictException, ForbiddenException, UnprocessableEntityException } from "@nestjs/common";

export const DOCUMENT_STAFF_ROLES = ["qms:engineer", "qms:reviewer", "qms:approver"];
export const OPEN_STATUSES = ["DRAFT", "IN_REVIEW", "APPROVED"];

// 확장자로 MIME을 정한다. 클라이언트가 보낸 Content-Type은 신뢰하지 않는다.
const ALLOWED_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  txt: "text/plain; charset=utf-8",
};

// 확장자 위장을 막기 위한 파일 시그니처(OOXML은 ZIP 컨테이너).
const MAGIC: Record<string, number[]> = {
  pdf: [0x25, 0x50, 0x44, 0x46, 0x2d],
  docx: [0x50, 0x4b, 0x03, 0x04], xlsx: [0x50, 0x4b, 0x03, 0x04], pptx: [0x50, 0x4b, 0x03, 0x04],
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  jpg: [0xff, 0xd8, 0xff], jpeg: [0xff, 0xd8, 0xff],
};

// platform:admin은 @ax/auth hasRole과 같게 모든 QMS 역할로 본다.
export function isDocumentStaff(roles: string[]): boolean {
  return roles.some((role) => role === "platform:admin" || DOCUMENT_STAFF_ROLES.includes(role));
}

export function assertDocTransition(current: string, expected: string) {
  if (current !== expected) throw new ConflictException(`Document version must be ${expected} but is ${current}`);
}

// 검토자는 작성자와, 승인자·발효자는 작성자·검토자와 달라야 한다.
export function assertDistinctSigners(step: "review" | "approve" | "release", actorId: string, version: { authoredBy: string; reviewedBy?: string | null }) {
  if (actorId === version.authoredBy) throw new ForbiddenException(`Author cannot ${step} the same document version`);
  if (step !== "review" && actorId === version.reviewedBy) throw new ForbiddenException(`Reviewer cannot ${step} the same document version`);
}

// 작성 서명은 본문을 올린 사람만 할 수 있다. 다른 사람이 대신 제출하면 업로더가 검토자로 빠져나갈 수 있다.
export function assertUploaderSubmits(actorId: string, uploadedBy: string | null | undefined) {
  if (!uploadedBy) throw new UnprocessableEntityException("Document file is required");
  if (actorId !== uploadedBy) throw new ForbiddenException("Only the user who uploaded the current file can submit it");
}

// busboy(multer)는 multipart 파일명을 latin1로 해석해 한글 이름이 깨진다. 이미 유니코드면 그대로 둔다.
export function decodeMultipartName(raw: string): string {
  if (/[^\x00-\xff]/.test(raw)) return raw;
  const decoded = Buffer.from(raw, "latin1").toString("utf8");
  return decoded.includes("\uFFFD") ? raw : decoded;
}

export function validateUpload(originalName: string, size: number, maxBytes: number) {
  const decoded = decodeMultipartName(originalName);
  // 제어 문자와 양방향 재정렬 문자(확장자 위장)는 거부한다.
  if (/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(decoded)) throw new UnprocessableEntityException("File name contains control characters");
  const name = decoded.replace(/[\\/]/g, "_").trim();
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const mime = ALLOWED_TYPES[ext];
  if (!name || name.length > 255) throw new UnprocessableEntityException("File name is missing or too long");
  if (!mime) throw new UnprocessableEntityException(`File type .${ext || "?"} is not allowed`);
  if (size <= 0) throw new UnprocessableEntityException("File is empty");
  if (size > maxBytes) throw new UnprocessableEntityException(`File exceeds ${maxBytes} bytes`);
  return { name, mime, ext };
}

export function assertFileSignature(ext: string, buffer: Buffer) {
  const magic = MAGIC[ext];
  if (magic) {
    if (!magic.every((byte, index) => buffer[index] === byte)) throw new UnprocessableEntityException(`File content does not match .${ext}`);
    return;
  }
  if (buffer.includes(0)) throw new UnprocessableEntityException("Text file must not contain binary data");
}

// 저장 경로는 내용 해시로 정한다. 사용자 입력(원본 파일명)은 쓰지 않고, 같은 개정의 이전 파일도 덮어쓰지 않는다.
export function storageKey(companyCode: string, documentId: string, versionId: string, contentSha256: string): string {
  const safe = /^[A-Za-z0-9_-]{1,32}$/;
  const uuid = /^[0-9a-f-]{36}$/i;
  if (!safe.test(companyCode) || !uuid.test(documentId) || !uuid.test(versionId) || !/^[0-9a-f]{64}$/.test(contentSha256)) throw new UnprocessableEntityException("Invalid storage key");
  return `${companyCode}/${documentId}/${versionId}/${contentSha256}.bin`;
}

// RFC 6266/5987. ASCII 대체 이름과 UTF-8 원본 이름을 함께 준다.
export function contentDisposition(fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7E]|["\\]/g, "_");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export function visibleVersions<T extends { status: string }>(versions: T[], staff: boolean): T[] {
  return staff ? versions : versions.filter((version) => version.status === "EFFECTIVE");
}
