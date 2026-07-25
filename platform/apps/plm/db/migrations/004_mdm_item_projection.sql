-- PLM 릴레이의 MDM 투영 상관키와 대상별 Outbox 전달 상태를 기록한다.
ALTER TABLE plm.products
  ADD COLUMN IF NOT EXISTS legacy_mdm_item_id uuid;

ALTER TABLE plm.outbox
  ADD COLUMN IF NOT EXISTS mes_delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS mdm_projection_delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS failed_at timestamptz,
  ADD COLUMN IF NOT EXISTS failure_reason varchar(500);
