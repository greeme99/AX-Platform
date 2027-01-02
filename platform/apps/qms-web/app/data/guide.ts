// AX-QMS E2E 시나리오, 현장 Playbook 및 화면별 사용설명서 데이터를 정의한다.
import type { GuideBook, GuideScenario, GuideTopic } from "../components/GuideScreen";

export const QMS_SCENARIOS: GuideScenario[] = [
  {
    id: "QMS-E2E-01",
    division: "MDM / MES G10",
    title: "불량·검사특성 코드 SSOT 및 MES 동기화",
    links: [{ label: "QMS Workbench", href: "/" }],
    steps: [
      "QMS 불량코드·검사특성 코드 마스터(/api/v1/quality-codes/defects, /characteristics)를 조회·등록합니다.",
      "qms.outbox에 기록된 com.ax.qms.defect-code.synced.v1 / characteristic-code.synced.v1 이벤트가 MES(:4000)로 전달됩니다.",
    ],
    expected: "QMS와 MES 양쪽의 불량코드·검사특성 코드가 동일하게 동기화됩니다.",
    status: "검증 완료",
  },
  {
    id: "QMS-E2E-02",
    division: "CRM / NCR / CAPA",
    title: "고객 클레임 연계 NCR 자동 생성 및 CAPA 추적",
    links: [{ label: "QMS Workbench", href: "/" }],
    steps: [
      "CRM 고객 클레임 이관 이벤트(com.ax.crm.customer-claim.referred.v1)를 QMS가 수신합니다.",
      "qms.nonconformances에 NCR이 자동 생성되고, Workbench에서 검사기준·Lot·NCR·CAPA 현황을 조회합니다.",
    ],
    expected: "클레임 기반 NCR과 감사 로그(qms.audit_logs)가 원자적으로 기록됩니다.",
    status: "검증 완료",
  },
];

export const QMS_BOOKS: GuideBook[] = [
  {
    id: "PB-QMS",
    code: "PB-QMS-01",
    title: "QMS 품질보증 현장 Playbook",
    summary: "검사기준 승인부터 Lot 판정, NCR·CAPA 및 G10 코드 SSOT 점검 절차",
    audience: "품질엔지니어 / 검사원 / 품질승인자",
    chapters: [
      {
        id: "CH-QMS-01",
        title: "검사기준·Lot 및 코드 동기화 점검",
        intro: "Rust QMS API(:4070)와 Workbench(:3004) 연계 흐름을 점검합니다.",
        cases: [
          {
            id: "QMS-PB-01",
            question: "QMS API 준비 상태와 DB 연결이 정상인가?",
            path: [{ label: "QMS Workbench", href: "/" }],
            steps: [{ text: "Workbench 상단 상태 확인 또는 GET /api/qms/health/ready 응답을 점검합니다." }],
            check: "status=ready, checks.database=up이 반환됩니다.",
            more: [{ label: "Health", value: "GET /api/v1/health/ready" }],
          },
          {
            id: "QMS-PB-02",
            question: "검사기준·Lot·NCR·CAPA 목록이 정상 조회되는가?",
            path: [{ label: "QMS Workbench", href: "/" }],
            steps: [{ text: "Workbench에서 조회를 실행해 검사기준·Lot·NCR·CAPA 건수를 확인합니다." }],
            check: "PostgreSQL qms 스키마의 데이터가 화면에 표시됩니다.",
            more: [{ label: "Endpoint", value: "/api/qms/inspection-specifications" }],
          },
          {
            id: "QMS-PB-03",
            question: "G10 불량·검사특성 코드가 MES로 릴레이되는가?",
            path: [{ label: "QMS Workbench", href: "/" }],
            steps: [{ text: "PUT /api/v1/quality-codes/defects/:code 실행 후 Outbox 릴레이를 확인합니다." }],
            check: "qms.outbox의 published_at이 기록되고 MES에 반영됩니다.",
            more: [{ label: "G10", value: "com.ax.qms.defect-code.synced.v1" }],
          },
        ],
      },
    ],
  },
];

export const QMS_MANUAL: GuideTopic[] = [
  {
    id: "MAN-QMS-01",
    title: "검사기준 및 Inspection Lot (/ )",
    purpose: "검사기준(DRAFT→IN_REVIEW→ACTIVE)과 Lot 검사 현황을 조회·관리합니다.",
    links: [{ label: "QMS Workbench 열기", href: "/" }],
    steps: ["검사기준 코드와 리비전을 입력해 등록하고 검토·활성화 절차를 진행합니다."],
    terms: [{ term: "G10 SSOT", meaning: "QMS가 소유하고 MES로 동기화하는 불량·검사특성 코드 마스터" }],
    knowledge: ["ax-qms-api(Rust :4070)가 Outbox 릴레이로 MES·CRM 이벤트를 전달합니다."],
  },
  {
    id: "MAN-QMS-02",
    title: "NCR · CAPA 및 고객 클레임 연계",
    purpose: "부적합(NCR)과 시정·예방조치(CAPA) 현황을 추적합니다.",
    links: [{ label: "QMS Workbench 열기", href: "/" }],
    steps: ["CRM에서 이관된 고객 클레임 NCR과 내부 NCR을 구분해 조치 상태를 점검합니다."],
    terms: [{ term: "NCR", meaning: "부적합 보고서(Nonconformance Report)" }],
    knowledge: ["동일 이벤트 ID 재수신 시 qms.processed_events로 중복을 차단합니다."],
  },
];
