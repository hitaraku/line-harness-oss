import { describe, expect, test } from 'vitest';
import {
  permissionsForRole,
  resolvePermissions,
  type StaffPermissionRow,
} from '../src/staff-permissions.js';

function override(
  permission: string,
  effect: 'grant' | 'revoke',
): StaffPermissionRow {
  return {
    id: `ov-${permission}-${effect}`,
    staff_id: 'staff-1',
    permission,
    effect,
    created_at: '2026-08-24T12:00:00.000+09:00',
  };
}

describe('role baselines', () => {
  test('staff cannot send broadcasts', () => {
    expect(permissionsForRole('staff')).not.toContain('broadcast.send');
  });

  test('staff can stop one', () => {
    // Stopping is the safe direction: whoever notices a bad send in progress
    // must not be held up by a permission check.
    expect(permissionsForRole('staff')).toContain('broadcast.stop');
  });

  test('owner holds every permission admin does', () => {
    const owner = new Set(permissionsForRole('owner'));
    for (const permission of permissionsForRole('admin')) {
      expect(owner.has(permission)).toBe(true);
    }
  });
});

describe('resolvePermissions', () => {
  test('with no overrides the role baseline applies unchanged', () => {
    const effective = resolvePermissions('staff', []);
    expect(effective.has('broadcast.read')).toBe(true);
    expect(effective.has('broadcast.send')).toBe(false);
  });

  test('a grant adds a single permission without widening the role', () => {
    const effective = resolvePermissions('staff', [override('broadcast.send', 'grant')]);
    expect(effective.has('broadcast.send')).toBe(true);
    // Still not an admin — nothing else came along with it.
    expect(effective.has('scenario.manage')).toBe(false);
    expect(effective.has('staff.manage')).toBe(false);
  });

  test('a revoke removes a permission the role would otherwise grant', () => {
    const effective = resolvePermissions('admin', [override('broadcast.send', 'revoke')]);
    expect(effective.has('broadcast.send')).toBe(false);
    expect(effective.has('broadcast.read')).toBe(true);
  });

  test('revoke wins over grant for the same permission', () => {
    // Taking a permission away is an explicit act and must not be undone by a
    // stale grant that happens to be applied later.
    const effective = resolvePermissions('staff', [
      override('broadcast.send', 'grant'),
      override('broadcast.send', 'revoke'),
    ]);
    expect(effective.has('broadcast.send')).toBe(false);
  });

  test('an unknown permission string is ignored rather than throwing', () => {
    const effective = resolvePermissions('staff', [override('broadcast.launch_missiles', 'grant')]);
    expect(effective.has('broadcast.read')).toBe(true);
    expect(effective.size).toBe(permissionsForRole('staff').length);
  });
});
