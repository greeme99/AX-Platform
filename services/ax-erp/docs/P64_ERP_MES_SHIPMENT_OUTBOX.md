# P64 ERP shipment instruction and FIFO reservation outbox

This stacked change starts from ERP #11 and keeps the existing dispatch gate fail-closed.

## Producer contract

- Shipment instruction outbox rows are emitted as CloudEvents 1.0 with type `com.ax.erp.shipment-instruction.issued.v1`, source `/domains/erp`, JSON content type, and the persisted outbox UUID as the retry-stable event ID.
- The ERP worker can relay this instruction separately to the P63 MES listener using mTLS. Its client identity and CA are provided through `MES_SHIPMENT_INSTRUCTION_MTLS_IDENTITY_FILE` and `MES_SHIPMENT_INSTRUCTION_MTLS_CA_FILE`; the endpoint is `MES_SHIPMENT_INSTRUCTION_URL`. All three must be configured together. No operational credentials are included here.
- An ERP FIFO reservation records a separate `com.ax.erp.shipment-lot-reservation.created.v1` outbox payload in the same PostgreSQL transaction as the reservation header and allocation rows. The payload carries instruction/line/reservation/request/allocation UUIDs, ERP item UUID, company, canonical WMS-sourced warehouse UUID and code, UOM, requested quantity, and ordered LOT allocation evidence.
- A repeated reservation request returns the same persisted allocation IDs and does not append a second evidence event. A payload conflict is rejected. Reservation evidence is intentionally not acknowledged or discarded by the generic worker: the P63 instruction listener does not implement this evidence event receiver yet.

## Verification

The isolated Wave 1 E2E runner applies migration 0005 after existing migrations. It checks additive columns and preserves existing inventory/LOT values, verifies the ERP-issued canonical event, forces the reservation-evidence insert to fail and asserts both reservation and event roll back, then verifies one event for concurrent identical reservation retries. It creates a short-lived synthetic CA and client identity with the P63 SPIFFE URI, runs a local HTTPS listener requiring client certificates, returns 503 once, and asserts the worker retries the same event ID and exact envelope before recording the MES-specific acknowledgement. Test certificates are temporary and are not stored in repository artifacts.

This is a producer-side synthetic mTLS contract test. It is not a deployment check of the actual MES listener, WMS, or production certificate chain. No shipment, inventory, accounting, or operational database posting is added; ERP `begin-dispatch` remains fail-closed.
