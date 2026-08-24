import { Hono, type Context } from 'hono';
import { decideApproval, listApprovals, recordAuditLog } from '@line-crm/db';
import { requireRole } from '../middleware/role-guard.js';
import { requirePermission } from '../middleware/permission-guard.js';
import { readSafetyConfig } from '../lib/safety-config.js';
import type { Env } from '../index.js';

const broadcastApprovals = new Hono<Env>();

/** Pending (and recently decided) approval requests. */
broadcastApprovals.get(
  '/api/broadcast-approvals',
  requireRole('owner', 'admin'),
  requirePermission('broadcast.approve'),
  async (c) => {
    const status = c.req.query('status');
    const valid = status === 'pending' || status === 'approved' || status === 'rejected';
    const limitRaw = c.req.query('limit');
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;

    const items = await listApprovals(c.env.DB, {
      status: valid ? status : undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
    });

    return c.json({ success: true, data: items });
  },
);

/**
 * Approve or reject a request.
 *
 * The decision is recorded in the audit log regardless of the
 * `AUDIT_LOG_ENABLED` flag: an approval IS the accountability record. If a
 * large send goes out because someone approved it, that fact has to survive
 * even on an install that did not switch on general request logging.
 */
async function decide(
  c: Context<Env>,
  decision: 'approved' | 'rejected',
): Promise<Response> {
  // Typed as a bare Context (the helper is shared by two routes), so the path
  // param is optional as far as TypeScript knows.
  const id = c.req.param('id');
  if (!id) {
    return c.json({ success: false, error: 'approval id is required' }, 400);
  }
  const staff = c.get('staff');
  if (!staff) {
    return c.json({ success: false, error: 'Unauthorized' }, 401);
  }

  let reason: string | null = null;
  try {
    const body = await c.req.json<{ reason?: unknown }>();
    if (typeof body?.reason === 'string') reason = body.reason;
  } catch {
    // Body is optional — a bare approve is fine.
  }

  const result = await decideApproval(c.env.DB, id, decision, staff, reason);

  if (!result.ok) {
    const status = result.error === 'not_found' ? 404 : 409;
    const message =
      result.error === 'self_approval'
        ? '自分がリクエストした配信は承認できません'
        : result.error === 'already_decided'
          ? 'この承認リクエストは既に処理済みです'
          : '承認リクエストが見つかりません';
    return c.json({ success: false, error: result.error, message }, status);
  }

  await recordAuditLog(c.env.DB, {
    staffId: staff.id,
    staffName: staff.name,
    staffRole: staff.role,
    action: 'POST',
    resourceType: 'broadcast-approvals',
    resourceId: id,
    path: new URL(c.req.url).pathname,
    statusCode: 200,
    ipAddress: c.req.header('CF-Connecting-IP') ?? null,
    userAgent: c.req.header('User-Agent') ?? null,
    detail: {
      decision,
      broadcastId: result.approval.broadcast_id,
      audienceCount: result.approval.audience_count,
      requestedBy: result.approval.requested_by,
    },
  });

  return c.json({ success: true, data: result.approval });
}

broadcastApprovals.post(
  '/api/broadcast-approvals/:id/approve',
  requireRole('owner', 'admin'),
  requirePermission('broadcast.approve'),
  (c) => decide(c, 'approved'),
);

broadcastApprovals.post(
  '/api/broadcast-approvals/:id/reject',
  requireRole('owner', 'admin'),
  requirePermission('broadcast.approve'),
  (c) => decide(c, 'rejected'),
);

/** Current guardrail configuration — lets the admin UI explain what is on. */
broadcastApprovals.get('/api/safety/config', requireRole('owner', 'admin'), (c) => {
  const config = readSafetyConfig(c.env);
  return c.json({ success: true, data: config });
});

export default broadcastApprovals;
