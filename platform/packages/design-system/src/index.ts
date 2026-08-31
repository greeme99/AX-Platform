// 전사 공통 UI Design System 패키지 진입점 (ADR-001). 토큰·preset·유틸·코어 컴포넌트를 export 한다.
export const DESIGN_SYSTEM_VERSION = "0.1.0";

export * from "./tokens.js";
export { axPreset } from "./tailwind-preset.js";
export { cn } from "./cn.js";
export { Badge, type BadgeProps, type BadgeTone, type StatusMapEntry } from "./components/Badge.js";
export { Button, type ButtonProps, type ButtonVariant, type ButtonSize } from "./components/Button.js";
export { Card, KpiCard, type CardProps, type KpiCardProps, type Trend } from "./components/Card.js";
export {
  DashboardShell,
  DashboardSection,
  DashboardKpiCard,
  DashboardKpiGrid,
  DashboardMenuCard,
  DashboardMenuGrid,
  MENU_TONE_ORDER,
  toneForIndex,
  statusFor,
  trendFor,
  type DashboardStatus,
  type DashboardTrend,
  type DashboardKpi,
  type DashboardKpiGridProps,
  type DashboardMenu,
  type DashboardMenuTone,
  type DashboardMenuGridProps,
  type DashboardSectionProps,
  type DashboardShellProps,
  type ThresholdOptions,
} from "./components/Dashboard.js";
