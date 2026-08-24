import type { Context, Next } from 'hono';
import { recordAuditLog } from '@line-crm/db';
import type { Env } from '../index.js';
import { readSafetyConfig } from '../lib/safety-config.js';

/** Methods that change state. GET/HEAD/OPTIONS are not recorded. */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Paths that would flood the log with machine traffic and carry no operator
 * intent. The LINE webhook in particular fires on every inbound message.
 */
const SKIPPED_PREFIXES = ['/webhook', '/api/liff/', '/api/public/', '/api/auth/'];

/**
 * Split `/api/broadcasts/abc-123/send` into a resource type and id.
 *
 * The second segment is only treated as an id when it does not look like a
 * sub-action word — otherwise `/api/segments/count` would record "count" as the
 * thing that was acted on.
 */
export function parseResource(path: string): { resourceType: string; resourceId: string | null } {
  const segments = path.split('/').filter(Boolean);
  const apiIndex = segments.indexOf('api');
  const rest = apiIndex >= 0 ? segments.slice(apiIndex + 1) : segments;

  const resourceType = rest[0] ?? 'unknown';
  const candidate = rest[1] ?? null;
  // Ids in this codebase are UUIDs or prefixed random strings — always long and
  // never a bare lowercase word.
  const looksLikeId = Boolean(candidate) && /[0-9]/.test(candidate!) && candidate!.length >= 8;

  return { resourceType, resourceId: looksLikeId ? candidate : null };
}

/**
 * Record every write request: who, what, when, from where.
 *
 * Two properties matter more than completeness:
 *
 *  - It never blocks the response. The row is written after `next()` resolves,
 *    handed to `waitUntil` so the client is not waiting on D1, and
 *    `recordAuditLog` swallows its own errors. A broken audit pipeline must not
 *    turn a successful send into a failure.
 *  - It records no request bodies. Bodies here carry channel secrets, API keys,
 *    and message content; the log keeps identity, target, and outcome instead.
 */
export async function auditLogMiddleware(c: Context<Env>, next: Next): Promise<void> {
  await next();

  const config = readSafetyConfig(c.env);
  if (!config.auditLogEnabled) return;

  const method = c.req.method.toUpperCase();
  if (!WRITE_METHODS.has(method)) return;

  const path = new URL(c.req.url).pathname;
  if (SKIPPED_PREFIXES.some((prefix) => path.startsWith(prefix))) return;

  const staff = c.get('staff');
  const { resourceType, resourceId } = parseResource(path);

  const write = recordAuditLog(c.env.DB, {
    staffId: staff?.id ?? null,
    staffName: staff?.name ?? null,
    staffRole: staff?.role ?? null,
    action: method,
    resourceType,
    resourceId,
    path,
    statusCode: c.res.status,
    // CF-Connecting-IP is set by Cloudflare's edge and cannot be spoofed by the
    // client, unlike X-Forwarded-For.
    ipAddress: c.req.header('CF-Connecting-IP') ?? null,
    userAgent: c.req.header('User-Agent') ?? null,
  });

  try {
    c.executionCtx.waitUntil(write);
  } catch {
    // No execution context (unit tests, some runtimes) — the promise still
    // runs, we simply cannot extend the request's lifetime for it.
    void write;
  }
}
