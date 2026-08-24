import { Hono } from 'hono';
import { listAuditLogs } from '@line-crm/db';
import { requireRole } from '../middleware/role-guard.js';
import { requirePermission } from '../middleware/permission-guard.js';
import { readSafetyConfig } from '../lib/safety-config.js';
import type { Env } from '../index.js';

const auditLogs = new Hono<Env>();

/**
 * Search the audit log.
 *
 * Restricted to owner/admin: the log records who did what, and handing that to
 * every staff account would turn an accountability tool into surveillance of
 * colleagues.
 */
auditLogs.get(
  '/api/audit-logs',
  requireRole('owner', 'admin'),
  requirePermission('audit.read'),
  async (c) => {
    const config = readSafetyConfig(c.env);
    if (!config.auditLogEnabled) {
      // Answer explicitly rather than returning an empty list — an operator
      // looking at a blank screen should be able to tell "nothing happened"
      // from "recording was never switched on".
      return c.json({
        success: true,
        enabled: false,
        message: 'Audit logging is disabled. Set AUDIT_LOG_ENABLED=true to record write operations.',
        data: { items: [], total: 0 },
      });
    }

    const query = c.req.query();
    const limit = query.limit ? Number.parseInt(query.limit, 10) : undefined;
    const offset = query.offset ? Number.parseInt(query.offset, 10) : undefined;

    const result = await listAuditLogs(c.env.DB, {
      staffId: query.staffId,
      resourceType: query.resourceType,
      resourceId: query.resourceId,
      action: query.action,
      since: query.since,
      until: query.until,
      limit: Number.isFinite(limit) ? limit : undefined,
      offset: Number.isFinite(offset) ? offset : undefined,
    });

    return c.json({
      success: true,
      enabled: true,
      data: result,
      retentionDays: config.dataRetentionDays,
    });
  },
);

export default auditLogs;
