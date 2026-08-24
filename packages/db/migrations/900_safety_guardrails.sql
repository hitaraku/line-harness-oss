-- Migration 900: Safety guardrails for business operation
-- Run: wrangler d1 execute your-database --file=packages/db/migrations/900_safety_guardrails.sql --remote
--
-- Numbered 900 on purpose. This is a fork-local migration, and upstream keeps
-- adding its own in the 0xx range — taking the next free number (071) would
-- collide with upstream's next migration on the very next sync. Starting
-- fork-local migrations at 900 leaves upstream ~830 numbers of headroom while
-- still sorting last, so fork changes always apply after upstream's.
--
-- Adds the storage behind four opt-in guardrails. Every feature stays dormant
-- until its environment variable is set, so applying this migration alone does
-- not change any existing behavior — it only creates empty tables and two
-- nullable columns.
--
--   1. audit_logs         — who did what, when (AUDIT_LOG_ENABLED)
--   2. broadcast_approvals— large sends need a second person (APPROVAL_THRESHOLD)
--   3. staff_permissions  — per-staff grants/revokes on top of roles (RBAC_ENABLED)
--   4. broadcasts.stop_*  — emergency stop flag checked between send batches
--
-- Note on `broadcasts`: the emergency stop is a flag column rather than a new
-- `status` value on purpose. `status` carries a CHECK constraint, and SQLite
-- cannot alter one without rebuilding the table — a destructive operation on a
-- table that holds live delivery state. A nullable flag is additive and lets a
-- stopped row keep its real status for reporting.

-- ---------------------------------------------------------------------------
-- 1. Audit log
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_logs (
  id            TEXT PRIMARY KEY,
  -- NULL when the caller authenticated with the env-level API key rather than
  -- a staff record. staff_name/staff_role are denormalized so the log stays
  -- readable after a staff member is deleted.
  staff_id      TEXT,
  staff_name    TEXT,
  staff_role    TEXT,
  action        TEXT NOT NULL,          -- HTTP method: POST / PUT / PATCH / DELETE
  resource_type TEXT NOT NULL,          -- first path segment after /api (e.g. 'broadcasts')
  resource_id   TEXT,                   -- second segment when it looks like an id
  path          TEXT NOT NULL,
  status_code   INTEGER,
  ip_address    TEXT,
  user_agent    TEXT,
  detail        TEXT,                   -- optional JSON blob, never request bodies
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours'))
);

-- created_at leads the composite indexes: the log is always read newest-first
-- and purged by age, so both paths scan a prefix rather than the whole table.
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_staff ON audit_logs(staff_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource ON audit_logs(resource_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action, created_at DESC);

-- ---------------------------------------------------------------------------
-- 2. Broadcast approval workflow
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS broadcast_approvals (
  id                TEXT PRIMARY KEY,
  broadcast_id      TEXT NOT NULL REFERENCES broadcasts (id) ON DELETE CASCADE,
  requested_by      TEXT NOT NULL,
  requested_by_name TEXT,
  audience_count    INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')) DEFAULT 'pending',
  decided_by        TEXT,
  decided_by_name   TEXT,
  decided_at        TEXT,
  reason            TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours'))
);

-- At most one pending request per broadcast — a partial unique index so
-- decided rows stay as history.
CREATE UNIQUE INDEX IF NOT EXISTS idx_broadcast_approvals_pending
  ON broadcast_approvals(broadcast_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_broadcast_approvals_status
  ON broadcast_approvals(status, created_at DESC);

-- ---------------------------------------------------------------------------
-- 3. Per-staff permission overrides
-- ---------------------------------------------------------------------------
-- Roles stay the baseline (owner / admin / staff). A row here adds one
-- permission to a single staff member ('grant') or takes one away ('revoke').
-- Revoke wins over grant so an explicit removal is never silently overridden.
CREATE TABLE IF NOT EXISTS staff_permissions (
  id         TEXT PRIMARY KEY,
  staff_id   TEXT NOT NULL REFERENCES staff_members (id) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  effect     TEXT NOT NULL CHECK (effect IN ('grant', 'revoke')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_permissions_unique
  ON staff_permissions(staff_id, permission);

-- ---------------------------------------------------------------------------
-- 4. Emergency stop
-- ---------------------------------------------------------------------------
ALTER TABLE broadcasts ADD COLUMN stop_requested_at TEXT;
ALTER TABLE broadcasts ADD COLUMN stop_requested_by TEXT;
