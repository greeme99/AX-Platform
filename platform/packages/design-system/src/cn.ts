// Tailwind 클래스 병합 유틸. MES lib/utils.ts에서 승격 — 전 앱 공통 사용.
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
