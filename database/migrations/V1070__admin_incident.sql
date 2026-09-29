-- =============================================================================
-- V1070 — System incident log (GET/POST/PATCH /api/v1/admin/incidents).
-- =============================================================================
-- A minimal, staff-only record of platform incidents: what broke, how bad, where
-- it stands, and which runbook applies. It is the list an on-call engineer opens
-- first and the one the overview's "open incidents" count is read from.
--
--   severity   SEV1 (platform down / data at risk) .. SEV4 (minor, no user impact
--              worth paging for), matching docs/operations/RUNBOOKS.md.
--   status     OPEN -> MITIGATED -> RESOLVED. MITIGATED means user impact has
--              stopped and the cause is still being worked; RESOLVED is terminal
--              for the lifecycle but a row may be re-opened (a relapse is the same
--              incident, not a new one), which clears resolved_at.
--   runbook_id an RB-NN id from RUNBOOKS.md, optional.
--   summary    staff-written free text. Staff only; never served to users, and the
--              console tells the writer not to paste personal data into it.
--
-- Not append-only: status and timestamps move. Every write is audited through
-- AuditRecorder (security_audit_event), which is where the history lives; this
-- table holds the current state. created_by / updated_by are staff attribution,
-- kept on account erasure like the audit log's actor column (AdminAccountErasure
-- declares the table). Default privileges (V1050) give nexora_app DML.
-- =============================================================================
CREATE TABLE admin_incident (
    id           uuid          NOT NULL PRIMARY KEY,
    title        varchar(200)  NOT NULL,
    severity     varchar(4)    NOT NULL,
    status       varchar(16)   NOT NULL DEFAULT 'OPEN',
    started_at   timestamptz   NOT NULL,
    mitigated_at timestamptz       NULL,
    resolved_at  timestamptz       NULL,
    summary      varchar(4000)     NULL,
    runbook_id   varchar(8)        NULL,
    created_by   uuid          NOT NULL,
    created_at   timestamptz   NOT NULL DEFAULT now(),
    updated_by   uuid          NOT NULL,
    updated_at   timestamptz   NOT NULL DEFAULT now(),
    CONSTRAINT admin_incident_severity_valid
        CHECK (severity IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
    CONSTRAINT admin_incident_status_valid
        CHECK (status IN ('OPEN', 'MITIGATED', 'RESOLVED')),
    CONSTRAINT admin_incident_title_not_blank CHECK (btrim(title) <> ''),
    CONSTRAINT admin_incident_runbook_format
        CHECK (runbook_id IS NULL OR runbook_id ~ '^RB-[0-9]{2,3}$'),
    -- resolved_at is set exactly when the incident is RESOLVED.
    CONSTRAINT admin_incident_resolved_shape
        CHECK ((status = 'RESOLVED') = (resolved_at IS NOT NULL)),
    CONSTRAINT admin_incident_resolved_after_start
        CHECK (resolved_at IS NULL OR resolved_at >= started_at),
    CONSTRAINT admin_incident_mitigated_after_start
        CHECK (mitigated_at IS NULL OR mitigated_at >= started_at)
);

-- The staff list: keyset on (started_at DESC, id DESC), optionally by status.
CREATE INDEX admin_incident_started_idx ON admin_incident (started_at DESC, id DESC);
-- The overview count and the "open" filter: few rows, read on every overview load.
CREATE INDEX admin_incident_unresolved_idx ON admin_incident (severity, started_at DESC)
    WHERE status <> 'RESOLVED';

CREATE TRIGGER admin_incident_touch
    BEFORE UPDATE ON admin_incident
    FOR EACH ROW EXECUTE FUNCTION nexora_touch_updated_at();

COMMENT ON TABLE admin_incident IS
    'System incident log: title, SEV1-4, OPEN/MITIGATED/RESOLVED, times, staff summary, RB-NN runbook. '
    'Staff only; every write audited via AuditRecorder. V1070.';
COMMENT ON COLUMN admin_incident.summary IS
    'Staff-written. Never served outside the admin console; must not carry personal data.';
