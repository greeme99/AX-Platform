// 범용 상태 뱃지. 도메인 상태맵(MES의 PLANNED/RELEASED 등)은 각 도메인이 statusMap으로 주입한다 — 도메인 지식을 플랫폼에 넣지 않는다.
import * as React from "react";
import { cn } from "../cn.js";

export type BadgeTone =
  | "neutral"
  | "info"
  | "progress"
  | "success"
  | "warning"
  | "danger"
  | "special";

const TONE_CLS: Record<BadgeTone, string> = {
  neutral: "bg-gray-100 text-gray-600 border-gray-200",
  info: "bg-blue-50 text-blue-700 border-blue-200",
  progress: "bg-indigo-50 text-indigo-700 border-indigo-200",
  success: "bg-green-50 text-green-700 border-green-200",
  warning: "bg-amber-50 text-amber-700 border-amber-200",
  danger: "bg-red-50 text-red-600 border-red-200",
  special: "bg-purple-50 text-purple-600 border-purple-200",
};

export interface StatusMapEntry {
  label: string;
  tone: BadgeTone;
}

export interface BadgeProps {
  /** 직접 라벨 지정 */
  label?: string;
  tone?: BadgeTone;
  /** 도메인 상태 코드 + 주입된 상태맵으로 라벨·톤 해석 */
  status?: string;
  statusMap?: Record<string, StatusMapEntry>;
  size?: "xs" | "sm" | "md";
  dot?: boolean;
  className?: string;
}

export function Badge({
  label,
  tone = "neutral",
  status,
  statusMap,
  size = "sm",
  dot = false,
  className,
}: BadgeProps): React.ReactElement {
  const resolved =
    status !== undefined
      ? (statusMap?.[status] ?? { label: status, tone: "neutral" as BadgeTone })
      : { label: label ?? "", tone };

  const sizeClass =
    size === "xs"
      ? "text-[10px] px-1.5 py-0.5"
      : size === "md"
        ? "text-[13px] px-2.5 py-1"
        : "text-[11px] px-2 py-0.5";

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded border font-medium whitespace-nowrap",
        sizeClass,
        TONE_CLS[resolved.tone],
        className,
      )}
    >
      {dot && (
        <span
          className={cn(
            "rounded-full shrink-0 bg-current opacity-80",
            size === "xs" ? "w-1 h-1" : "w-1.5 h-1.5",
          )}
        />
      )}
      {resolved.label}
    </span>
  );
}
