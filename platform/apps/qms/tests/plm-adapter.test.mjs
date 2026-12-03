// PLM 어댑터의 회사-사업장 대응 파싱과 리비전 기반 상태·단종 판정을 검증한다(DEC-QP-001 §2.2·§2.3).
import assert from "node:assert/strict";
import test from "node:test";
import { parseSiteMap, revisionSummary } from "../dist/plm/plm-product.client.js";

test("PLM_SITE_IDS 파싱: 회사별 사업장 집합, 빈 항목·형식 오류 무시", () => {
  const map = parseSiteMap(" 1000=SITE-A, SITE-B ;2000=SITE-C;;bad;3000=");
  assert.deepEqual([...map.keys()], ["1000", "2000"]);
  assert.deepEqual([...map.get("1000")], ["SITE-A", "SITE-B"]);
  assert.equal(parseSiteMap(undefined).size, 0);
});

test("리비전 요약: Released 우선, 없으면 최신 state, 전부 Obsolete면 단종, 조회 실패는 UNKNOWN", () => {
  const r = (id, state) => ({ id, part_master_id: "p", revision: id, state });
  assert.deepEqual(revisionSummary([r("c", "InWork"), r("b", "Released"), r("a", "Superseded")]), { status: "RELEASED", currentRevisionId: "b", discontinued: false });
  assert.deepEqual(revisionSummary([r("b", "Review"), r("a", "Obsolete")]), { status: "REVIEW", currentRevisionId: null, discontinued: false });
  assert.deepEqual(revisionSummary([r("b", "Obsolete"), r("a", "Obsolete")]), { status: "OBSOLETE", currentRevisionId: null, discontinued: true });
  assert.deepEqual(revisionSummary([]), { status: "NO_REVISION", currentRevisionId: null, discontinued: false });
  assert.deepEqual(revisionSummary(null), { status: "UNKNOWN", currentRevisionId: null, discontinued: false });
});
