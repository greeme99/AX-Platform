// 전사 Design Token SSOT (ADR-001). MES 포털(G-MES 4.0 스타일)에서 승격. 색상·타이포의 유일한 원천 — 앱별 재정의 금지.
// 주의. MES globals.css와 tailwind.config.ts 간 드리프트(navy-700, status 색)를 본 토큰으로 통일했다 (tailwind.config.ts 값 채택).

export const colors = {
  navy: {
    900: "#111A3A",
    800: "#18244A",
    700: "#1E2D5A",
    600: "#263570",
  },
  blue: {
    600: "#1976D2",
    500: "#2196F3",
    100: "#EAF3FF",
    50: "#F0F7FF",
  },
  gray: {
    50: "#F8FAFC",
    100: "#F1F5F9",
    200: "#E2E8F0",
    300: "#CBD5E1",
    400: "#94A3B8",
    500: "#64748B",
    600: "#475569",
    700: "#334155",
    800: "#1E293B",
    900: "#0F172A",
  },
  status: {
    normal: "#22C55E",
    warning: "#F59E0B",
    danger: "#EF4444",
    info: "#2196F3",
  },
} as const;

export const fontFamily = {
  sans: ["Pretendard", "Noto Sans KR", "Arial", "sans-serif"],
} as const;

export const fontSize = {
  xs: ["12px", { lineHeight: "1.5" }],
  sm: ["13px", { lineHeight: "1.5" }],
  md: ["14px", { lineHeight: "1.6" }],
  lg: ["18px", { lineHeight: "1.5" }],
  xl: ["24px", { lineHeight: "1.4" }],
} as const;

export const radius = {
  sm: "2px",
  DEFAULT: "4px",
  md: "6px",
  lg: "8px",
} as const;

export type StatusTone = keyof typeof colors.status;
