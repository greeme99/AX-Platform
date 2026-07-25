# @ax/design-system v0.1

전사 공통 UI 토큰·컴포넌트 (ADR-001). MES 포털(G-MES 4.0 스타일)에서 승격했다.

## 구성

| 모듈 | 내용 |
|---|---|
| `tokens` | 색상(navy/blue/gray/status)·타이포·radius의 SSOT |
| `axPreset` | Tailwind preset — 앱 config에서 `presets: [axPreset]`로 소비 |
| `cn` | clsx + tailwind-merge 클래스 병합 유틸 |
| `Badge` | 범용 상태 뱃지. 도메인 상태맵은 `statusMap`으로 주입 |
| `Button` | primary / secondary / ghost / danger × sm / md / lg |
| `Card`, `KpiCard` | 표준 컨테이너, KPI 카드(외부 아이콘 의존 없음) |

## 사용 규칙

1. 색상·폰트를 앱에서 재정의하지 않는다. 필요하면 플랫폼 팀 백로그로 토큰 추가를 요청한다.
2. 도메인 상태(예. MES의 PLANNED/RELEASED)는 도메인이 `Record<string, StatusMapEntry>`로 정의해 Badge에 주입한다. 플랫폼에 도메인 지식을 넣지 않는다.

```tsx
// tailwind.config.ts
import { axPreset } from "@ax/design-system";
export default { presets: [axPreset], content: ["./src/**/*.{ts,tsx}"] };

// 도메인 상태맵 주입 예 (MES)
const WO_STATUS = {
  PLANNED: { label: "계획", tone: "neutral" },
  IN_PROGRESS: { label: "진행중", tone: "progress" },
  COMPLETED: { label: "완료", tone: "success" },
} satisfies Record<string, StatusMapEntry>;

<Badge status={wo.status} statusMap={WO_STATUS} dot />
```

## 알려진 정합화 이력

MES `globals.css`(navy-700 `#1E2E5A`, status `#4CAF50`)와 `tailwind.config.ts`(`#1E2D5A`, `#22C55E`)의 값 불일치를 발견했고, 본 패키지는 **tailwind.config.ts 값을 정본으로 채택**했다. MES는 P1 수렴 시 globals.css의 CSS 변수를 본 토큰으로 교체한다.
