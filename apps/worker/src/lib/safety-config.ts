/**
 * Opt-in safety guardrails, read from the environment.
 *
 * Every guardrail is off unless its variable is set. A small single-operator
 * install keeps working with no configuration; a team turns on what it needs.
 * Nothing here reads the database, so it is cheap enough to call per request.
 */

export interface SafetyConfig {
  /** AUDIT_LOG_ENABLED=true — record every write request. */
  auditLogEnabled: boolean;
  /** DATA_RETENTION_DAYS=90 — purge audit rows older than this from cron. */
  dataRetentionDays: number | null;
  /** APPROVAL_THRESHOLD=100 — audiences at or above this need a second person. */
  approvalThreshold: number | null;
  /** DAILY_BROADCAST_LIMIT=10 — refuse further sends once reached (429). */
  dailyBroadcastLimit: number | null;
  /** REQUIRE_SEND_CONFIRMATION=true — a send needs an explicit `confirmed: true`. */
  requireSendConfirmation: boolean;
  /** RBAC_ENABLED=true — enforce per-permission checks on guarded routes. */
  rbacEnabled: boolean;
}

export interface SafetyEnv {
  AUDIT_LOG_ENABLED?: string;
  DATA_RETENTION_DAYS?: string;
  APPROVAL_THRESHOLD?: string;
  DAILY_BROADCAST_LIMIT?: string;
  REQUIRE_SEND_CONFIRMATION?: string;
  RBAC_ENABLED?: string;
}

/**
 * Wrangler passes every var through as a string, and an unset secret arrives as
 * undefined. Accept the spellings an operator is likely to type; anything else
 * is false so a typo fails closed (the feature stays off) rather than silently
 * half-on.
 */
function parseBoolean(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on';
}

/**
 * Positive integers only. Zero, negatives, and garbage all read as "not
 * configured" — a limit of 0 would silently block every send, which is never
 * what someone means by setting a limit.
 */
function parsePositiveInt(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

export function readSafetyConfig(env: SafetyEnv): SafetyConfig {
  return {
    auditLogEnabled: parseBoolean(env.AUDIT_LOG_ENABLED),
    dataRetentionDays: parsePositiveInt(env.DATA_RETENTION_DAYS),
    approvalThreshold: parsePositiveInt(env.APPROVAL_THRESHOLD),
    dailyBroadcastLimit: parsePositiveInt(env.DAILY_BROADCAST_LIMIT),
    requireSendConfirmation: parseBoolean(env.REQUIRE_SEND_CONFIRMATION),
    rbacEnabled: parseBoolean(env.RBAC_ENABLED),
  };
}
