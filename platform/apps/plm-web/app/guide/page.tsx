// AX-PLM 사용자 가이드 전체 화면(/guide, STD-UI-10 v2.0).
"use client";

import { GuideScreen } from "../components/GuideScreen";
import { PLM_BOOKS, PLM_MANUAL, PLM_SCENARIOS } from "../data/guide";

const store = {
  load: async () => {
    const res = await fetch("/api/plm/health/playbook-progress", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { progress?: Record<string, number[]> };
    return data.progress ?? {};
  },
  save: async (cases: Record<string, number[]>) => {
    const res = await fetch("/api/plm/health/playbook-progress", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "idempotency-key": crypto.randomUUID() },
      body: JSON.stringify({ cases }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  },
};

export default function PlmGuidePage() {
  return (
    <GuideScreen
      brand="AX-PLM"
      badge="PLM HQ"
      mainName="ax-plm-main"
      scenarios={PLM_SCENARIOS}
      books={PLM_BOOKS}
      manual={PLM_MANUAL}
      store={store}
      note="AX-PLM 사용자 가이드 (STD-UI-10 v2.0 · API :4040 연동)"
    />
  );
}
