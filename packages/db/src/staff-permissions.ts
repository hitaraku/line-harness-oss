import { jstNow } from './utils.js';

/**
 * Permission model.
 *
 * Roles stay the baseline and cover the common cases; a `staff_permissions` row
 * adjusts one permission for one staff member on top of that. This keeps the
 * existing three-role setup working untouched while allowing "this one person
 * may also send broadcasts".
 */
export const PERMISSIONS = [
  'broadcast.read',
  'broadcast.create',
  'broadcast.send',
  'broadcast.stop',
  'broadcast.approve',
  'scenario.manage',
  'form.manage',
  'friend.read',
  'friend.manage',
  'staff.manage',
  'account.manage',
  'audit.read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];
export type StaffRole = 'owner' | 'admin' | 'staff';

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

/**
 * Role baselines.
 *
 * - `owner` holds every permission, including the destructive ones.
 * - `admin` runs day-to-day delivery: broadcasts (read/create/send/stop),
 *   scenarios, forms, friends, and approving someone else's large send.
 * - `staff` is read-centric — it can look at broadcasts and friends and stop a
 *   send in progress, but cannot start one.
 *
 * `broadcast.stop` sits in every role on purpose: stopping is the safe
 * direction. Someone who notices a bad send in progress should never be held up
 * by a permission check.
 */
const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  owner: PERMISSIONS,
  admin: [
    'broadcast.read',
    'broadcast.create',
    'broadcast.send',
    'broadcast.stop',
    'broadcast.approve',
    'scenario.manage',
    'form.manage',
    'friend.read',
    'friend.manage',
    'audit.read',
  ],
  staff: ['broadcast.read', 'broadcast.stop', 'friend.read'],
};

export function permissionsForRole(role: StaffRole): readonly Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export interface StaffPermissionRow {
  id: string;
  staff_id: string;
  permission: string;
  effect: 'grant' | 'revoke';
  created_at: string;
}

export async function getStaffPermissionOverrides(
  db: D1Database,
  staffId: string,
): Promise<StaffPermissionRow[]> {
  const rows = await db
    .prepare('SELECT * FROM staff_permissions WHERE staff_id = ?')
    .bind(staffId)
    .all<StaffPermissionRow>();
  return rows.results ?? [];
}

/**
 * Effective permissions = role baseline + grants − revokes.
 *
 * Revoke wins over grant for the same permission, and the unique index on
 * (staff_id, permission) means only one of the two can exist anyway. Taking a
 * permission away is an explicit act, so it must not be undone by a stale grant.
 */
export function resolvePermissions(
  role: StaffRole,
  overrides: readonly StaffPermissionRow[],
): Set<Permission> {
  const effective = new Set<Permission>(permissionsForRole(role));
  for (const row of overrides) {
    if (!isPermission(row.permission)) continue;
    if (row.effect === 'grant') effective.add(row.permission);
  }
  for (const row of overrides) {
    if (!isPermission(row.permission)) continue;
    if (row.effect === 'revoke') effective.delete(row.permission);
  }
  return effective;
}

export async function getEffectivePermissions(
  db: D1Database,
  staffId: string,
  role: StaffRole,
): Promise<Set<Permission>> {
  const overrides = await getStaffPermissionOverrides(db, staffId);
  return resolvePermissions(role, overrides);
}

/** Upsert one override. Passing the same permission twice replaces the effect. */
export async function setStaffPermission(
  db: D1Database,
  staffId: string,
  permission: Permission,
  effect: 'grant' | 'revoke',
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO staff_permissions (id, staff_id, permission, effect, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(staff_id, permission) DO UPDATE SET effect = excluded.effect`,
    )
    .bind(crypto.randomUUID(), staffId, permission, effect, jstNow())
    .run();
}

/** Drop an override so the staff member falls back to their role baseline. */
export async function clearStaffPermission(
  db: D1Database,
  staffId: string,
  permission: Permission,
): Promise<void> {
  await db
    .prepare('DELETE FROM staff_permissions WHERE staff_id = ? AND permission = ?')
    .bind(staffId, permission)
    .run();
}
