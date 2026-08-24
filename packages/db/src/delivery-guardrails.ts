import { jstNow } from './utils.js';

/**
 * Emergency stop and daily send cap.
 *
 * The stop flag is a column rather than a `status` value: `broadcasts.status`
 * carries a CHECK constraint that SQLite cannot extend without rebuilding a
 * table full of live delivery state. A nullable flag is additive, and a stopped
 * row keeps its real status for reporting.
 */

export interface StopRequestResult {
  ok: boolean;
  /** False when the row was not in a stoppable state (already sent, or absent). */
  alreadyFinished: boolean;
}

/**
 * Ask a running broadcast to stop.
 *
 * Only `sending` / `scheduled` rows are flagged — stopping an already-`sent`
 * broadcast is meaningless and would misreport what happened. The flag is set
 * once: a second request on an already-flagged row leaves the original
 * requester and timestamp intact, so the audit trail shows who stopped it
 * first.
 */
export async function requestBroadcastStop(
  db: D1Database,
  broadcastId: string,
  staffId: string | null,
): Promise<StopRequestResult> {
  const result = await db
    .prepare(
      `UPDATE broadcasts
          SET stop_requested_at = ?, stop_requested_by = ?
        WHERE id = ?
          AND status IN ('sending', 'scheduled')
          AND stop_requested_at IS NULL`,
    )
    .bind(jstNow(), staffId, broadcastId)
    .run();

  if (result.meta.changes) return { ok: true, alreadyFinished: false };

  // Nothing changed — either it is already flagged (fine, treat as success) or
  // it is not in a stoppable state.
  const row = await db
    .prepare('SELECT status, stop_requested_at FROM broadcasts WHERE id = ?')
    .bind(broadcastId)
    .first<{ status: string; stop_requested_at: string | null }>();

  if (row?.stop_requested_at) return { ok: true, alreadyFinished: false };
  return { ok: false, alreadyFinished: true };
}

/**
 * Read the stop flag. Called between send batches, so it stays a single
 * indexed-by-primary-key lookup and never caches — the whole point is to see a
 * flag set moments ago by another request.
 */
export async function isStopRequested(
  db: D1Database,
  broadcastId: string,
): Promise<boolean> {
  const row = await db
    .prepare('SELECT stop_requested_at FROM broadcasts WHERE id = ?')
    .bind(broadcastId)
    .first<{ stop_requested_at: string | null }>();
  return Boolean(row?.stop_requested_at);
}

/**
 * Broadcasts that started sending today (JST).
 *
 * Counts by `sent_at` when present and falls back to `created_at` for rows
 * still in flight, so a send that is running right now already counts against
 * the cap instead of only after it finishes.
 */
export async function countBroadcastsSentToday(db: D1Database): Promise<number> {
  // Day boundary in naive JST: both `sent_at` and `created_at` are written as
  // JST strings, so comparing against a JST prefix is consistent. Using a UTC
  // boundary here would shift the window by nine hours.
  const todayJst = jstNow().slice(0, 10); // YYYY-MM-DD

  const row = await db
    .prepare(
      `SELECT COUNT(*) AS total FROM broadcasts
        WHERE status IN ('sending', 'sent')
          AND substr(COALESCE(sent_at, created_at), 1, 10) = ?`,
    )
    .bind(todayJst)
    .first<{ total: number }>();

  return Number(row?.total ?? 0);
}
