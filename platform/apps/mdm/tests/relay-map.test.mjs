// MDM_RELAY_MAP 멀티 타깃 Fan-Out 파서 단위 테스트 (ADR-025 S-2).
import assert from "node:assert/strict";
import test from "node:test";
import { parseRelayMap } from "../dist/common/relay-map.js";

test("empty or malformed input returns empty map", () => {
  assert.deepEqual(parseRelayMap(undefined), {});
  assert.deepEqual(parseRelayMap(""), {});
  assert.deepEqual(parseRelayMap("{not-json"), {});
  assert.deepEqual(parseRelayMap("[]"), {});
});

test("multi-target array format is preserved and deduplicated by target name", () => {
  const raw = JSON.stringify({
    "com.ax.mdm.item.created.v1": [
      { target: "wms", url: "http://127.0.0.1:4030/api/v1/internal/events/mdm-item-upserted" },
      { target: "erp-proto", url: "http://127.0.0.1:8000/api/v1/internal/events/mdm-item-upserted" },
      { target: "wms", url: "http://127.0.0.1:9999/duplicate" },
      { target: "", url: "http://127.0.0.1:9999/invalid" },
    ],
  });

  assert.deepEqual(parseRelayMap(raw), {
    "com.ax.mdm.item.created.v1": [
      { target: "wms", url: "http://127.0.0.1:4030/api/v1/internal/events/mdm-item-upserted" },
      { target: "erp-proto", url: "http://127.0.0.1:8000/api/v1/internal/events/mdm-item-upserted" },
    ],
  });
});

test("legacy single-string URL format is normalized to default target", () => {
  const raw = JSON.stringify({
    "com.ax.mdm.partner.created.v1": "http://127.0.0.1:4020/api/v1/internal/events/mdm-partner-upserted",
  });

  assert.deepEqual(parseRelayMap(raw), {
    "com.ax.mdm.partner.created.v1": [
      { target: "default", url: "http://127.0.0.1:4020/api/v1/internal/events/mdm-partner-upserted" },
    ],
  });
});
