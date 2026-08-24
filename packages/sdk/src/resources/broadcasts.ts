import type { HttpClient } from '../http.js'
import type { ApiResponse, Broadcast, CreateBroadcastInput, UpdateBroadcastInput, SegmentCondition } from '../types.js'

/** Result of a dry-run send: what would happen, with nothing sent. */
export interface BroadcastSendPreview {
  broadcastId: string
  title: string
  targetType: string
  audienceCount: number | null
  /** False when the delivery mode has no cheap pre-send count. */
  audienceCountExact: boolean
}

export class BroadcastsResource {
  constructor(
    private readonly http: HttpClient,
    private readonly defaultAccountId?: string,
  ) {}

  async list(params?: { accountId?: string }): Promise<Broadcast[]> {
    const accountId = params?.accountId ?? this.defaultAccountId
    const query = accountId ? `?lineAccountId=${accountId}` : ''
    const res = await this.http.get<ApiResponse<Broadcast[]>>(`/api/broadcasts${query}`)
    return res.data
  }

  async get(id: string): Promise<Broadcast> {
    const res = await this.http.get<ApiResponse<Broadcast>>(`/api/broadcasts/${id}`)
    return res.data
  }

  async create(input: CreateBroadcastInput & { lineAccountId?: string; idempotencyKey?: string }): Promise<Broadcast> {
    const { idempotencyKey, ...body } = input
    if (!body.lineAccountId && this.defaultAccountId) {
      body.lineAccountId = this.defaultAccountId
    }
    const res = idempotencyKey
      ? await this.http.post<ApiResponse<Broadcast>>(
          '/api/broadcasts',
          body,
          { 'Idempotency-Key': idempotencyKey },
        )
      : await this.http.post<ApiResponse<Broadcast>>('/api/broadcasts', body)
    return res.data
  }

  async update(id: string, input: UpdateBroadcastInput): Promise<Broadcast> {
    const res = await this.http.put<ApiResponse<Broadcast>>(`/api/broadcasts/${id}`, input)
    return res.data
  }

  async delete(id: string): Promise<void> {
    await this.http.delete(`/api/broadcasts/${id}`)
  }

  /**
   * Send a broadcast.
   *
   * `options` drives the server-side safety guardrails:
   *   - `dryRun: true` reports the audience size and sends nothing.
   *   - `confirmed: true` acknowledges that size, required when the deployment
   *     sets `REQUIRE_SEND_CONFIRMATION`.
   *
   * Both are omitted by default, so an install with no guardrails configured
   * behaves exactly as before.
   */
  async send(
    id: string,
    options?: { confirmed?: boolean; dryRun?: boolean },
  ): Promise<Broadcast> {
    const res = await this.http.post<ApiResponse<Broadcast>>(
      `/api/broadcasts/${id}/send`,
      options ?? undefined,
    )
    return res.data
  }

  /**
   * How many people this broadcast would reach, without sending anything.
   *
   * `audienceCountExact` is false for delivery modes where no cheap count
   * exists (multi-account dedup); the number is only known at send time there,
   * so a caller must not present it as a promise.
   */
  async previewSend(id: string): Promise<BroadcastSendPreview> {
    const res = await this.http.post<ApiResponse<BroadcastSendPreview>>(
      `/api/broadcasts/${id}/send`,
      { dryRun: true },
    )
    return res.data
  }

  /** Ask a running broadcast to stop after the batch it is on. */
  async stop(id: string): Promise<void> {
    await this.http.post<ApiResponse<unknown>>(`/api/broadcasts/${id}/stop`)
  }

  async sendToSegment(id: string, conditions: SegmentCondition): Promise<Broadcast> {
    const res = await this.http.post<ApiResponse<Broadcast>>(
      `/api/broadcasts/${id}/send-segment`,
      { conditions },
    )
    return res.data
  }
}
