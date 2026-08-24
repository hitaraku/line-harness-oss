import { beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * Emergency stop, at the level that matters: a stop requested mid-run must
 * actually prevent the next batch from going to LINE. Batches already handed
 * over cannot be recalled, so the guarantee is "bounded overshoot of one
 * batch" — the same shape as the quota gate next door.
 */
const dbMocks = {
  getBroadcasts: vi.fn(),
  getBroadcastById: vi.fn(),
  getQueuedBroadcasts: vi.fn(),
  updateBroadcastStatus: vi.fn(),
  updateBroadcastBatchProgress: vi.fn(),
  getFriendsByTag: vi.fn(),
  jstNow: vi.fn(() => '2026-08-21T12:00:00.000'),
  updateBroadcastLineRequestId: vi.fn(),
  createBroadcastInsight: vi.fn(),
  getLineAccountById: vi.fn(),
  isStopRequested: vi.fn(async () => false),
};
vi.mock('@line-crm/db', () => dbMocks);
// No real delays: the stealth pacing between batches is irrelevant here.
vi.mock('./stealth.js', () => ({
  calculateStaggerDelay: () => 0,
  sleep: async () => {},
  addMessageVariation: (text: string) => text,
  jitterDeliveryTime: (t: string) => t,
  addJitter: () => 0,
}));

const { processQueuedBroadcasts } = await import('./broadcast.js');

type LineClient = import('@line-crm/line-sdk').LineClient;

const queuedRow = {
  id: 'bc-stop-1',
  title: 'queued send',
  message_type: 'text',
  message_content: 'hello',
  target_type: 'all',
  target_tag_id: null,
  status: 'sending',
  scheduled_at: null,
  sent_at: null,
  total_count: 0,
  success_count: 0,
  created_at: '2026-08-11T12:00:00.000+09:00',
  account_ids: null,
  dedup_priority: null,
  failed_account_ids: null,
  dedup_progress: null,
  batch_lock_at: null,
  batch_offset: 0,
  track_links: 0,
  line_account_id: null,
  alt_text: null,
  segment_conditions: JSON.stringify({
    operator: 'AND',
    rules: [{ type: 'is_following', value: true }],
  }),
};

/** Minimal DB stub for the queued batch loop (mirrors quota-batch-gate.test.ts). */
function makeBatchDb(friendTotal: number) {
  const friends = Array.from({ length: friendTotal }, (_, i) => ({
    id: `f-${i}`,
    line_user_id: `U${i}`,
    display_name: `friend ${i}`,
  }));
  const state = { logged: 0 };
  const db = {
    prepare(sql: string) {
      const stmt = {
        bind() { return stmt; },
        async first() {
          if (sql.includes('FROM messages_log')) return { count: state.logged };
          if (sql.includes('FROM broadcasts')) return { count: 0 };
          if (sql.includes('FROM friends')) return { count: friendTotal };
          return null;
        },
        async all() {
          if (sql.includes('line_user_id')) return { results: friends };
          return { results: [] };
        },
        async run() { return { meta: { changes: 1 } }; },
      };
      return stmt;
    },
    async batch(stmts: unknown[]) {
      state.logged += stmts.length;
      return [];
    },
  };
  return { db: db as unknown as D1Database, state };
}

beforeEach(() => {
  for (const fn of Object.values(dbMocks)) fn.mockClear();
  dbMocks.getQueuedBroadcasts.mockResolvedValue([queuedRow]);
  dbMocks.isStopRequested.mockImplementation(async () => false);
});

describe('queued batch loop emergency stop', () => {
  test('no stop requested → every batch sends and the row completes', async () => {
    // 600 recipients = 2 multicast batches (500 + 100).
    const { db, state } = makeBatchDb(600);
    const client = { multicast: vi.fn(async () => ({})), broadcast: vi.fn() };

    await processQueuedBroadcasts(db, client as unknown as LineClient, undefined);

    expect(client.multicast).toHaveBeenCalledTimes(2);
    expect(state.logged).toBe(600);
    expect(dbMocks.updateBroadcastStatus).toHaveBeenCalledWith(
      expect.anything(), queuedRow.id, 'sent',
    );
  });

  test('stop requested before the first batch → nothing is sent', async () => {
    const { db, state } = makeBatchDb(600);
    const client = { multicast: vi.fn(async () => ({})), broadcast: vi.fn() };
    dbMocks.isStopRequested.mockResolvedValue(true);

    await processQueuedBroadcasts(db, client as unknown as LineClient, undefined);

    expect(client.multicast).not.toHaveBeenCalled();
    expect(state.logged).toBe(0);
    // Not finalized — the row was stopped, not completed.
    expect(dbMocks.updateBroadcastStatus).not.toHaveBeenCalled();
    // Progress persisted with the lock released, so nothing is left claimed.
    expect(dbMocks.updateBroadcastBatchProgress).toHaveBeenCalledWith(
      expect.anything(), queuedRow.id, 0, 0,
    );
  });

  test('stop requested mid-run → the batch in flight finishes, the next never starts', async () => {
    const { db, state } = makeBatchDb(600);
    const client = { multicast: vi.fn(async () => ({})), broadcast: vi.fn() };
    // False for the first check, true afterwards: the operator hits stop while
    // batch 1 is going out.
    let checks = 0;
    dbMocks.isStopRequested.mockImplementation(async () => {
      checks += 1;
      return checks > 1;
    });

    await processQueuedBroadcasts(db, client as unknown as LineClient, undefined);

    // Exactly one batch of 500 reached LINE; the remaining 100 did not.
    expect(client.multicast).toHaveBeenCalledTimes(1);
    expect(state.logged).toBe(500);
    expect(dbMocks.updateBroadcastBatchProgress).toHaveBeenCalledWith(
      expect.anything(), queuedRow.id, 500, 0,
    );
    expect(dbMocks.updateBroadcastStatus).not.toHaveBeenCalled();
  });
});
