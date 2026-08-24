import type { MiddlewareHandler } from 'hono';
import { getEffectivePermissions, type Permission } from '@line-crm/db';
import type { Env } from '../index.js';
import { readSafetyConfig } from '../lib/safety-config.js';

/**
 * Per-permission guard, layered on top of `requireRole`.
 *
 * Dormant unless `RBAC_ENABLED=true`: without it every request passes straight
 * through, so mounting this on a route changes nothing for installs that have
 * not opted in. That is what makes it safe to apply broadly — including to
 * routes that today have no guard at all.
 *
 * `env-owner` (the caller authenticating with the env-level API key rather than
 * a staff record) is always allowed. It is the break-glass identity the setup
 * CLI hands out, and it has no staff row to attach overrides to.
 */
export function requirePermission(permission: Permission): MiddlewareHandler<Env> {
  return async (c, next) => {
    const config = readSafetyConfig(c.env);
    if (!config.rbacEnabled) return next();

    const staff = c.get('staff');
    if (!staff) {
      return c.json({ success: false, error: 'permission_denied', permission }, 403);
    }
    if (staff.id === 'env-owner') return next();

    const effective = await getEffectivePermissions(c.env.DB, staff.id, staff.role);
    if (!effective.has(permission)) {
      return c.json(
        {
          success: false,
          error: 'permission_denied',
          permission,
          message: `この操作には ${permission} 権限が必要です`,
        },
        403,
      );
    }

    return next();
  };
}
