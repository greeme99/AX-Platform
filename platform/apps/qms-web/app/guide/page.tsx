"use client";
// AX-QMS STD-UI-10 v2.0 사용자 가이드(E2E 시나리오·Playbook·사용설명서) 페이지를 렌더링한다.
import { GuideScreen, type GuideStore } from "../components/GuideScreen";
import "../components/guide-screen.css";
import { QMS_BOOKS, QMS_MANUAL, QMS_SCENARIOS } from "../data/guide";

const store: GuideStore = {
  async load() {
    try {
      const res = await fetch("/api/qms/health/playbook-progress", { cache: "no-store" });
      if (!res.ok) return {};
      const data = await res.json();
      return data?.cases ?? {};
    } catch {
      return {};
    }
  },
  async save(cases) {
    try {
      const res = await fetch("/api/qms/health/playbook-progress", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cases }),
      });
      return await res.json();
    } catch {
      return { ok: false };
    }
  },
};

export default function QmsGuidePage() {
  return (
    <GuideScreen
      brand="AX-QMS"
      badge="QMS HQ"
      mainName="AX-QMS"
      home="/"
      scenarios={QMS_SCENARIOS}
      books={QMS_BOOKS}
      manual={QMS_MANUAL}
      store={store}
      note="PostgreSQL(qms.playbook_progress)에 Playbook 체크 진행 상태가 저장됩니다."
    />
  );
}
