/**
 * Turn a server-side safety guardrail refusal into something an AI agent can
 * relay to a human.
 *
 * The Worker refuses a send with a specific status and a structured body — the
 * recipient count that needs confirming, the approval request that was opened,
 * the daily cap that was reached. Collapsing that into "Error: HTTP 428" would
 * lead an agent to retry blindly or give up, when the correct move is to go ask
 * the operator. Enforcement stays on the server: nothing here can grant a send
 * that the API refused.
 */

interface GuardrailResponse {
  success: false;
  guardrail: string;
  status: number;
  message: string;
  detail: unknown;
  nextStep: string;
}

/** Shape the Worker's guardrail responses share. */
interface GuardrailBody {
  error?: string;
  message?: string;
  data?: unknown;
}

const NEXT_STEPS: Record<string, string> = {
  confirmation_required:
    "Report the recipient count to the operator and wait for an explicit go-ahead. Only then call the tool again with confirmed: true. Do not set it on your own.",
  approval_required:
    "An approval request has been created. A different staff member with admin rights has to approve it — you cannot approve your own request. Tell the operator who needs to act.",
  daily_limit_reached:
    "The daily send cap for this deployment has been reached. Do not retry today; raise it with the operator if the send is urgent.",
  permission_denied:
    "This API key lacks the permission for this operation. Ask the operator to grant it rather than trying another route.",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Returns a structured refusal, or null when the error is an ordinary failure
 * that should be reported as-is.
 */
export function describeGuardrailRefusal(error: unknown): GuardrailResponse | null {
  if (!isRecord(error)) return null;

  const status = typeof error.status === "number" ? error.status : null;
  if (status === null) return null;

  // 428 Precondition Required / 403 Forbidden / 429 Too Many Requests are the
  // three the guardrails use. Other 4xx codes are real client errors.
  if (status !== 428 && status !== 403 && status !== 429) return null;

  const body = isRecord(error.body) ? (error.body as GuardrailBody) : null;
  const code = typeof body?.error === "string" ? body.error : null;
  if (!code || !(code in NEXT_STEPS)) return null;

  return {
    success: false,
    guardrail: code,
    status,
    message: body?.message ?? String(error),
    detail: body?.data ?? null,
    nextStep: NEXT_STEPS[code],
  };
}
