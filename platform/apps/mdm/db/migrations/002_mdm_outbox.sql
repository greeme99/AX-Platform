-- Transactional Outbox (ADR-005). 도메인 트랜잭션과 원자적으로 Event를 적재하고 릴레이가 발행한다.
CREATE TABLE mdm.outbox (
    id              UUID PRIMARY KEY,
    type            VARCHAR(200) NOT NULL,
    source          VARCHAR(100) NOT NULL,
    time            TIMESTAMP NOT NULL,
    payload         JSONB NOT NULL,
    created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
    published_at    TIMESTAMP,
    attempts        INT NOT NULL DEFAULT 0
);

-- 미발행 행만 인덱싱(릴레이 폴링 최적화)
CREATE INDEX idx_outbox_unpublished ON mdm.outbox(published_at) WHERE published_at IS NULL;
