// AX-PLM 사용자 가이드 데이터(E2E 시나리오 · 현장 Playbook · 사용설명서).
import type { GuideBook, GuideScenario, GuideTopic } from "../components/GuideScreen";

export const PLM_SCENARIOS: GuideScenario[] = [
  {
    id: "PLM-E2E-01",
    division: "PLM · MDM 위임",
    title: "제품/리비전 등록 → EBOM 구성 → ECO 승인 및 MDM 위임 발행",
    links: [{ label: "PLM 워크벤치", href: "/" }],
    steps: [
      "제품 관리 탭에서 신규 제품과 리비전을 등록한다.",
      "EBOM 탭에서 자재 구조를 편성하고 변경 관리(ECO) 승인을 처리한다.",
      "MDM(:4010) 위임 품목(source_system=PLM) 24건 및 MES(:4000) 릴리즈 이벤트를 확인한다.",
    ],
    expected: "MDM과 MES로 최신 리비전과 BOM이 전파된다.",
    status: "통과",
  },
];

export const PLM_BOOKS: GuideBook[] = [
  {
    id: "plm-field",
    code: "Playbook-01",
    title: "AX-PLM 현장 플레이북",
    summary: "설계 변경(ECO), BOM 정합성, 준법/EoL 관리 및 MDM 위임 체크리스트입니다.",
    audience: "PLM 엔지니어 · 설계 검토자 · 승인자",
    chapters: [
      {
        id: "plm-ch-1",
        title: "1. ECO 승인 및 MDM 위임 점검",
        intro: "리비전 릴리즈 전 필수 문서와 BOM 구성을 확인합니다.",
        cases: [
          {
            id: "PLM-PB-01",
            question: "신규 리비전 릴리즈 전 설계 문서·BOM·준법 검토가 완료되었는가?",
            path: [{ label: "PLM 워크벤치", href: "/" }],
            prep: [{ label: "역할", value: "plm:engineer / plm:approver" }],
            steps: [
              { text: "제품 및 리비전 상태를 검토한다." },
              { text: "EBOM 구성 품목과 대체 자재를 점검한다." },
              { text: "ECO 승인 후 Outbox 릴레이 상태를 확인한다." },
            ],
            check: "ECO 승인 완료 및 MDM 위임 발행 확인",
            more: [{ label: "DB 스키마", value: "axedp.plm (:4040)" }],
          },
        ],
      },
    ],
  },
];

export const PLM_MANUAL: GuideTopic[] = [
  {
    id: "plm-man-1",
    title: "PLM 워크벤치 및 MDM 위임 구조",
    purpose: "제품·EBOM·ECO·기술문서·준법(RoHS/EoL)을 통합 관리하고 MDM으로 마스터를 위임합니다.",
    links: [{ label: "PLM 워크벤치", href: "/" }],
    steps: [
      "상단 탭에서 제품, EBOM, 변경관리(ECO), 기술문서, 준법/EoL 화면으로 이동한다.",
      "Playbook 진도는 /api/plm/health/playbook-progress를 통해 PostgreSQL axedp.plm에 저장된다.",
    ],
    terms: [
      { term: "PLM → MDM 위임", meaning: "품목/BOM 원천을 PLM에서 작성하고 MDM을 통해 전사 배포하는 구조" },
      { term: "ECO", meaning: "승인 완료된 설계 변경 지시" },
    ],
    knowledge: ["회사코드는 AX 표준(STD-ARC-11)을 따른다."],
  },
];
