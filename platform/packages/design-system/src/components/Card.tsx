// 표준 카드 컨테이너와 KPI 카드. MES KpiCard에서 승격 — 아이콘은 인라인 SVG로 외부 의존 제거.
import * as React from "react";
import { cn } from "../cn.js";
import type { StatusTone } from "../tokens.js";

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  padded?: boolean;
}

export function Card({
  padded = true,
  className,
  ...rest
}: CardProps): React.ReactElement {
  return (
    <div
      className={cn(
        "bg-white rounded border border-gray-200",
        padded && "p-3",
        className,
      )}
      {...rest}
    />
  );
}

// ---------- KPI Card ----------

export type Trend = "up" | "down" | "flat";

const DOT_CLS: Record<Exclude<StatusTone, "info">, string> = {
  normal: "bg-status-normal",
  warning: "bg-status-warning",
  danger: "bg-status-danger",
};

const TREND_COLOR: Record<Trend, string> = {
  up: "text-green-500",
  down: "text-red-500",
  flat: "text-gray-400",
};

function TrendIcon({ trend }: { trend: Trend }): React.ReactElement {
  // lucide 의존 제거를 위한 인라인 SVG (TrendingUp/Down/Minus 형상)
  const paths: Record<Trend, string> = {
    up: "M3 17l6-6 4 4 8-8M15 7h6v6",
    down: "M3 7l6 6 4-4 8 8M15 17h6v-6",
    flat: "M5 12h14",
  };
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[trend]} />
    </svg>
  );
}

export interface KpiCardProps {
  title: string;
  value: string | number;
  unit?: string;
  status?: Exclude<StatusTone, "info">;
  trend?: Trend;
  trendLabel?: string;
  onClick?: () => void;
  className?: string;
}

export function KpiCard({
  title,
  value,
  unit,
  status = "normal",
  trend = "flat",
  trendLabel,
  onClick,
  className,
}: KpiCardProps): React.ReactElement {
  return (
    <div
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={onClick ? (e) => e.key === "Enter" && onClick() : undefined}
      className={cn(
        "bg-white rounded border border-gray-200 p-3 flex flex-col gap-2 transition-shadow",
        onClick && "cursor-pointer hover:shadow-md hover:border-blue-300",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-gray-500 leading-tight truncate">
          {title}
        </span>
        <span className={cn("w-2 h-2 rounded-full shrink-0", DOT_CLS[status])} />
      </div>
      <div className="flex items-end gap-1">
        <span className="text-xl font-bold text-gray-900 leading-none">
          {value}
        </span>
        {unit && <span className="text-[11px] text-gray-400 mb-0.5">{unit}</span>}
      </div>
      <div
        className={cn("flex items-center gap-1 text-[11px]", TREND_COLOR[trend])}
      >
        <TrendIcon trend={trend} />
        {trendLabel && <span>{trendLabel}</span>}
      </div>
    </div>
  );
}
