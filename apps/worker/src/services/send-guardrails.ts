import type { Context } from 'hono';
import {
  countBroadcastsSentToday,
  getPendingApproval,
  hasApprovedApproval,
  requestBroadcastApproval,
  type Broadcast as DbBroadcast,
} from '@line-crm/db';
import type { Env } from '../index.js';
import { readSafetyConfig } from '../lib/safety-config.js';
import { estimateSendAudience } from './quota.js';

/**
 * Pre-send guardrails for `POST /api/broadcasts/:id/send`.
 *
 * Ordered cheapest-and-most-absolute first: a daily cap is a hard operational
 * limit, a dry run never sends by definition, approval is an organizational
 * gate, and the confirmation step is the last thing between an intent and a
 * delivery. Each returns a Response when the send must stop; `null` means
 * carry on into the existing quota and delivery logic.
 */

export interface SendOptions {
  /** Caller explicitly acknowledged the audience size. */
  confirmed: boolean;
  /** Report the audience and send nothing. */
  dryRun: boolean;
}

/**
 * Read the two guardrail flags off a send request body.
 *
 * The body is optional on this endpoint today, so a parse failure means "no
 * options given", not a bad request.
 */
export async function readSendOptions(c: Context<Env>): Promise<SendOptions> {
  try {
    const body = await c.req.json<{ confirmed?: unknown; dryRun?: unknown }>();
    return {
      confirmed: body?.confirmed === true,
      dryRun: body?.dryRun === true,
    };
  } catch {
    return { confirmed: false, dryRun: false };
  }
}

/**
 * Audience size for a pending send.
 *
 * `estimateSendAudience` returns null for multi-account-dedup, where no cheap
 * count exists. A null audience must never be treated as zero: that would slip
 * past both the approval threshold and the confirmation preview. Callers below
 * treat null as "unknown, assume it needs the gate".
 */
async function audienceFor(db: D1Database, broadcast: DbBroadcast): Promise<number | null> {
  return estimateSendAudience(db, broadcast);
}

export async function evaluateSendGuardrails(
  c: Context<Env>,
  broadcast: DbBroadcast,
  options: SendOptions,
): Promise<Response | null> {
  const config = readSafetyConfig(c.env);
  const staff = c.get('staff');
  const audience = await audienceFor(c.env.DB, broadcast);

  // 1. Daily send cap ------------------------------------------------------
  // A dry run is exempt: it sends nothing, and refusing to even count would
  // make the cap harder to work around safely rather than easier.
  if (config.dailyBroadcastLimit !== null && !options.dryRun) {
    const sentToday = await countBroadcastsSentToday(c.env.DB);
    if (sentToday >= config.dailyBroadcastLimit) {
      return c.json(
        {
          success: false,
          error: 'daily_limit_reached',
          message: `本日の配信上限（${config.dailyBroadcastLimit} 件）に達しました`,
          data: { sentToday, limit: config.dailyBroadcastLimit },
        },
        429,
      );
    }
  }

  // 2. Dry run -------------------------------------------------------------
  // Always available, with or without opt-in: answering "how many people would
  // this reach" can never cause harm, and gating it behind configuration would
  // just push operators toward sending to find out.
  if (options.dryRun) {
    return c.json({
      success: true,
      dryRun: true,
      data: {
        broadcastId: broadcast.id,
        title: broadcast.title,
        targetType: broadcast.target_type,
        audienceCount: audience,
        audienceCountExact: audience !== null,
      },
      message:
        audience === null
          ? '対象者数はこの配信方式では事前に確定できません（送信時に算出されます）'
          : `この条件では ${audience} 人に配信されます。送信するには confirmed: true を指定してください。`,
    });
  }

  // 3. Approval workflow ---------------------------------------------------
  if (config.approvalThreshold !== null && staff && staff.role === 'staff') {
    // Unknown audience counts as crossing the threshold. The alternative —
    // letting an uncountable send through unapproved — is exactly the
    // "AI sent to everyone" case the threshold exists to prevent.
    const crossesThreshold = audience === null || audience >= config.approvalThreshold;

    if (crossesThreshold && !(await hasApprovedApproval(c.env.DB, broadcast.id))) {
      const approval = await requestBroadcastApproval(c.env.DB, {
        broadcastId: broadcast.id,
        requestedBy: staff.id,
        requestedByName: staff.name,
        audienceCount: audience ?? 0,
      });

      const pending = await getPendingApproval(c.env.DB, broadcast.id);
      return c.json(
        {
          success: false,
          error: 'approval_required',
          message:
            `対象者数が承認閾値（${config.approvalThreshold} 人）を超えています。` +
            'admin 以上の別のスタッフによる承認が必要です。',
          data: {
            approvalId: approval.id,
            status: pending?.status ?? approval.status,
            audienceCount: audience,
            threshold: config.approvalThreshold,
          },
        },
        403,
      );
    }
  }

  // 4. Explicit confirmation ----------------------------------------------
  // Last gate, so the audience number in this response is the same one the
  // other checks just used. An AI agent calling the API gets the count back
  // and has to come round again with `confirmed: true`.
  if (config.requireSendConfirmation && !options.confirmed) {
    return c.json(
      {
        success: false,
        error: 'confirmation_required',
        message:
          audience === null
            ? 'この配信を実行するには confirmed: true が必要です'
            : `この配信は ${audience} 人に送信されます。実行するには confirmed: true を指定してください。`,
        data: {
          broadcastId: broadcast.id,
          audienceCount: audience,
          audienceCountExact: audience !== null,
        },
      },
      428,
    );
  }

  return null;
}
