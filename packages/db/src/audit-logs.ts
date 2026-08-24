import { jstNow, toJstString } from './utils.js';

/**
 * Audit log — one row per write request (POST / PUT / PATCH / DELETE).
 *
 * Recording is best-effort by design: an insert failure must never turn a
 * successful delivery into an error response, so every writer here swallows
 * its own errors and the middleware runs the insert outside the response path.
 */
export interface AuditLog {
  id: string;
  staff_id: string | null;
  staff_name: string | null;
  staff_role: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  path: string;
  status_code: number | null;
  ip_address: string | null;
  user_agent: string | null;
  detail: string | null;
  created_at: string;
}

export interface RecordAuditLogInput {
  staffId?: string | null;
  staffName?: string | null;
  staffRole?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  path: string;
  statusCode?: number | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  /** Structured extras (never a raw request body — those can carry secrets). */
  detail?: Record<string, unknown> | null;
}

/** Longest value we keep for free-form columns, so one odd request cannot bloat a row. */
const MAX_TEXT = 512;

function clip(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value;
}

/**
 * Insert one audit row. Returns true when the row landed.
 *
 * Never throws: the caller is on the tail of a request that already succeeded,
 * and losing an audit row is strictly better than failing that request. The
 * failure is logged so a broken audit pipeline is still visible in `wrangler
 * tail`.
 */
export async function recordAuditLog(
  db: D1Database,
  input: RecordAuditLogInput,
): Promise<boolean> {
  try {
    await db
      .prepare(
        `INSERT INTO audit_logs
           (id, staff_id, staff_name, staff_role, action, resource_type,
            resource_id, path, status_code, ip_address, user_agent, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        crypto.randomUUID(),
        input.staffId ?? null,
        clip(input.staffName),
        input.staffRole ?? null,
        input.action,
        input.resourceType,
        clip(input.resourceId),
        clip(input.path),
        input.statusCode ?? null,
        clip(input.ipAddress),
        clip(input.userAgent),
        input.detail ? clip(JSON.stringify(input.detail)) : null,
        jstNow(),
      )
      .run();
    return true;
  } catch (err) {
    console.error('[audit-log] failed to record entry:', err);
    return false;
  }
}

export interface ListAuditLogsFilter {
  staffId?: string;
  resourceType?: string;
  resourceId?: string;
  action?: string;
  /** Inclusive lower bound on created_at (JST ISO string). */
  since?: string;
  /** Inclusive upper bound on created_at (JST ISO string). */
  until?: string;
  limit?: number;
  offset?: number;
}

export interface ListAuditLogsResult {
  items: AuditLog[];
  total: number;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** Search the audit log, newest first. */
export async function listAuditLogs(
  db: D1Database,
  filter: ListAuditLogsFilter = {},
): Promise<ListAuditLogsResult> {
  const where: string[] = [];
  const binds: unknown[] = [];

  if (filter.staffId) {
    where.push('staff_id = ?');
    binds.push(filter.staffId);
  }
  if (filter.resourceType) {
    where.push('resource_type = ?');
    binds.push(filter.resourceType);
  }
  if (filter.resourceId) {
    where.push('resource_id = ?');
    binds.push(filter.resourceId);
  }
  if (filter.action) {
    where.push('action = ?');
    binds.push(filter.action.toUpperCase());
  }
  if (filter.since) {
    where.push('created_at >= ?');
    binds.push(filter.since);
  }
  if (filter.until) {
    where.push('created_at <= ?');
    binds.push(filter.until);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(filter.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const offset = Math.max(filter.offset ?? 0, 0);

  const countRow = await db
    .prepare(`SELECT COUNT(*) AS total FROM audit_logs ${whereSql}`)
    .bind(...binds)
    .first<{ total: number }>();

  const rows = await db
    .prepare(
      `SELECT * FROM audit_logs ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, limit, offset)
    .all<AuditLog>();

  return { items: rows.results ?? [], total: Number(countRow?.total ?? 0) };
}

/**
 * Delete audit rows older than `retentionDays`.
 *
 * Bounded by `maxRows` per call so a first run against a large backlog cannot
 * blow the Worker's wall-clock budget — the cron simply trims again next tick.
 */
export async function purgeAuditLogs(
  db: D1Database,
  retentionDays: number,
  maxRows = 1000,
): Promise<number> {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return 0;

  // Compare in the same shape the rows are written in. `created_at` holds a JST
  // ISO string with an explicit '+09:00' suffix (jstNow), and these comparisons
  // are lexicographic in SQLite — handing it a UTC 'Z' string would shift the
  // cutoff by nine hours and delete a day's tail early.
  const cutoff = toJstString(new Date(Date.now() - retentionDays * 24 * 60 * 60_000));
  const result = await db
    .prepare(
      `DELETE FROM audit_logs
        WHERE id IN (
          SELECT id FROM audit_logs WHERE created_at < ? ORDER BY created_at ASC LIMIT ?
        )`,
    )
    .bind(cutoff, maxRows)
    .run();

  return result.meta.changes ?? 0;
}
