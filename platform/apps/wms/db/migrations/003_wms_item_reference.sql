-- AX-WMS MDM 품목 소비 Projection. 품목 원본은 MDM/PLM에 있고 WMS는 Active·UOM 검증용 Snapshot만 소유한다.
CREATE TABLE wms.item_references (
    item_id UUID PRIMARY KEY,
    item_code VARCHAR(50) NOT NULL,
    item_name VARCHAR(200) NOT NULL,
    base_uom VARCHAR(10) NOT NULL,
    status VARCHAR(20) NOT NULL CHECK (status IN ('DRAFT','ACTIVE','INACTIVE','OBSOLETE')),
    company_code VARCHAR(10) NOT NULL,
    revision VARCHAR(20) NOT NULL,
    source_updated_at TIMESTAMP NOT NULL
);
CREATE INDEX idx_wms_item_reference_scope ON wms.item_references(company_code, status);
