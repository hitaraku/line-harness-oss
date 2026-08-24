import { describe, expect, test, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = join(__dirname, '..');
const MIGRATIONS_DIR = join(PKG_ROOT, 'migrations');

const BENIGN = /duplicate column name|already exists/i;

function execSafe(db: Database.Database, sql: string): void {
  for (const stmt of sql
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean)) {
    try {
      db.exec(stmt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!BENIGN.test(msg)) throw err;
    }
  }
}

function setupDbWithMigrations(): Database.Database {
  const db = new Database(':memory:');
  execSafe(db, readFileSync(join(PKG_ROOT, 'schema.sql'), 'utf8'));

  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()) {
    execSafe(db, readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
  }

  return db;
}

function columns(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    (c) => c.name,
  );
}

/**
 * Both new tables carry real foreign keys, so the rows they point at have to
 * exist before any of this can be exercised.
 */
function seedReferences(db: Database.Database): void {
  db.prepare(
    `INSERT INTO broadcasts (id, title, message_type, message_content)
     VALUES ('bc-1', 'test', 'text', 'hello'), ('bc-2', 'test 2', 'text', 'hello')`,
  ).run();
  db.prepare(
    `INSERT INTO staff_members (id, name, role, api_key)
     VALUES ('staff-1', 'Tester', 'staff', 'lh_test_key')`,
  ).run();
}

describe('900_safety_guardrails', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = setupDbWithMigrations();
    seedReferences(db);
  });

  test('audit_logs table exists with the identity and target columns', () => {
    const cols = columns(db, 'audit_logs');
    for (const name of [
      'staff_id',
      'staff_name',
      'staff_role',
      'action',
      'resource_type',
      'resource_id',
      'ip_address',
      'created_at',
    ]) {
      expect(cols).toContain(name);
    }
  });

  test('broadcast_approvals allows only one pending request per broadcast', () => {
    db.prepare(
      `INSERT INTO broadcast_approvals (id, broadcast_id, requested_by, audience_count, status)
       VALUES ('a1', 'bc-1', 'staff-1', 500, 'pending')`,
    ).run();

    // A second pending row for the same broadcast must be rejected — retrying a
    // blocked send should reuse the open request, not pile up new ones.
    expect(() =>
      db
        .prepare(
          `INSERT INTO broadcast_approvals (id, broadcast_id, requested_by, audience_count, status)
           VALUES ('a2', 'bc-1', 'staff-1', 500, 'pending')`,
        )
        .run(),
    ).toThrow();

    // A decided row alongside it is fine: the partial index only covers pending.
    expect(() =>
      db
        .prepare(
          `INSERT INTO broadcast_approvals (id, broadcast_id, requested_by, audience_count, status)
           VALUES ('a3', 'bc-1', 'staff-1', 500, 'approved')`,
        )
        .run(),
    ).not.toThrow();
  });

  test('broadcast_approvals rejects a status outside the three known states', () => {
    expect(() =>
      db
        .prepare(
          `INSERT INTO broadcast_approvals (id, broadcast_id, requested_by, audience_count, status)
           VALUES ('a4', 'bc-2', 'staff-1', 10, 'maybe')`,
        )
        .run(),
    ).toThrow();
  });

  test('staff_permissions holds one row per (staff, permission)', () => {
    db.prepare(
      `INSERT INTO staff_permissions (id, staff_id, permission, effect)
       VALUES ('p1', 'staff-1', 'broadcast.send', 'grant')`,
    ).run();

    expect(() =>
      db
        .prepare(
          `INSERT INTO staff_permissions (id, staff_id, permission, effect)
           VALUES ('p2', 'staff-1', 'broadcast.send', 'revoke')`,
        )
        .run(),
    ).toThrow();
  });

  test('broadcasts gains the stop flag without touching the status constraint', () => {
    const cols = columns(db, 'broadcasts');
    expect(cols).toContain('stop_requested_at');
    expect(cols).toContain('stop_requested_by');

    // The status CHECK is deliberately untouched: extending it would mean
    // rebuilding a table full of live delivery state.
    const sql = (
      db
        .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'broadcasts'`)
        .get() as { sql: string }
    ).sql;
    expect(sql).toContain("'draft', 'scheduled', 'sending', 'sent'");
    expect(sql).not.toContain("'cancelled'");
  });

  test('a fresh install starts with no guardrail state', () => {
    // Applying the migration must not switch anything on by itself.
    const auditCount = db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as { n: number };
    const approvalCount = db.prepare('SELECT COUNT(*) AS n FROM broadcast_approvals').get() as { n: number };
    const permissionCount = db.prepare('SELECT COUNT(*) AS n FROM staff_permissions').get() as { n: number };

    expect(auditCount.n).toBe(0);
    expect(approvalCount.n).toBe(0);
    expect(permissionCount.n).toBe(0);
  });
});
