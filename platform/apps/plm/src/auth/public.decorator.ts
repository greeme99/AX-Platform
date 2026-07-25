// 인증 없이 접근할 수 있는 제한된 Endpoint를 표시한다.
import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "isPublic";
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
