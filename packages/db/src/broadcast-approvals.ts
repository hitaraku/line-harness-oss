import { jstNow } from './utils.js';

/**
 * Approval workflow for large broadcasts.
 *
 * A send whose audience crosses `APPROVAL_THRESHOLD` is not executed — it
 * parks a pending request that a second person with approval rights has to
 * decide. Self-approval is rejected at the API layer so the check is a real
 * second pair of eyes rather than a formality.
 */
export interface BroadcastApproval {
  id: string;
  broadcast_id: string;
  requested_by: string;
  requested_by_name: string | null;
  audience_count: number;
  status: 'pending' | 'approved' | 'rejected';
  decided_by: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  reason: string | null;
  created_at: string;
}

export interface CreateApprovalInput {
  broadcastId: string;
  requestedBy: string;
  requestedByName?: string | null;
  audienceCount: number;
}

/**
 * Create a pending request, or return the one already pending for this
 * broadcast. Retrying a blocked send must not pile up duplicate requests, so
 * this is idempotent per broadcast.
 */
export async function requestBroadcastApproval(
  db: D1Database,
  input: CreateApprovalInput,
): Promise<BroadcastApproval> {
  const existing = await getPendingApproval(db, input.broadcastId);
  if (existing) return existing;

  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO broadcast_approvals
         (id, broadcast_id, requested_by, requested_by_name, audience_count, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
    )
    .bind(
      id,
      input.broadcastId,
      input.requestedBy,
      input.requestedByName ?? null,
      input.audienceCount,
      jstNow(),
    )
    .run();

  const created = await getApprovalById(db, id);
  if (!created) throw new Error('Failed to create approval request');
  return created;
}

export async function getApprovalById(
  db: D1Database,
  id: string,
): Promise<BroadcastApproval | null> {
  return db
    .prepare('SELECT * FROM broadcast_approvals WHERE id = ?')
    .bind(id)
    .first<BroadcastApproval>();
}

export async function getPendingApproval(
  db: D1Database,
  broadcastId: string,
): Promise<BroadcastApproval | null> {
  return db
    .prepare(
      `SELECT * FROM broadcast_approvals
        WHERE broadcast_id = ? AND status = 'pending'`,
    )
    .bind(broadcastId)
    .first<BroadcastApproval>();
}

/**
 * True when this broadcast carries a decided approval that permits sending.
 * Checked by the send route before it lets a threshold-crossing send through.
 */
export async function hasApprovedApproval(
  db: D1Database,
  broadcastId: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS ok FROM broadcast_approvals
        WHERE broadcast_id = ? AND status = 'approved' LIMIT 1`,
    )
    .bind(broadcastId)
    .first<{ ok: number }>();
  return Boolean(row?.ok);
}

export async function listApprovals(
  db: D1Database,
  filter: { status?: 'pending' | 'approved' | 'rejected'; limit?: number } = {},
): Promise<BroadcastApproval[]> {
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
  const rows = filter.status
    ? await db
        .prepare(
          `SELECT * FROM broadcast_approvals WHERE status = ?
            ORDER BY created_at DESC LIMIT ?`,
        )
        .bind(filter.status, limit)
        .all<BroadcastApproval>()
    : await db
        .prepare('SELECT * FROM broadcast_approvals ORDER BY created_at DESC LIMIT ?')
        .bind(limit)
        .all<BroadcastApproval>();
  return rows.results ?? [];
}

export type DecideResult =
  | { ok: true; approval: BroadcastApproval }
  | { ok: false; error: 'not_found' | 'already_decided' | 'self_approval' };

/**
 * Approve or reject a pending request.
 *
 * `WHERE status = 'pending'` makes the transition atomic: two reviewers racing
 * on the same request produce one decision and one `already_decided`, rather
 * than the second silently overwriting the first.
 */
export async function decideApproval(
  db: D1Database,
  id: string,
  decision: 'approved' | 'rejected',
  decider: { id: string; name?: string | null },
  reason?: string | null,
): Promise<DecideResult> {
  const approval = await getApprovalById(db, id);
  if (!approval) return { ok: false, error: 'not_found' };
  if (approval.status !== 'pending') return { ok: false, error: 'already_decided' };
  // The whole point of the workflow is a second person. Blocking this at the
  // data layer means no API path can bypass it.
  if (approval.requested_by === decider.id) return { ok: false, error: 'self_approval' };

  const result = await db
    .prepare(
      `UPDATE broadcast_approvals
          SET status = ?, decided_by = ?, decided_by_name = ?, decided_at = ?, reason = ?
        WHERE id = ? AND status = 'pending'`,
    )
    .bind(decision, decider.id, decider.name ?? null, jstNow(), reason ?? null, id)
    .run();

  if (!result.meta.changes) return { ok: false, error: 'already_decided' };

  const updated = await getApprovalById(db, id);
  if (!updated) return { ok: false, error: 'not_found' };
  return { ok: true, approval: updated };
}
