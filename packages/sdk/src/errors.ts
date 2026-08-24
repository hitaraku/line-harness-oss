export class LineHarnessError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly endpoint: string,
    /**
     * Parsed error body, when the response had one.
     *
     * Safety guardrails answer with structured detail — the audience size that
     * needs confirming, the approval request that was opened, the daily cap
     * that was hit — and a caller cannot act on any of that from the message
     * string alone.
     */
    public readonly body?: unknown,
  ) {
    super(message)
    this.name = 'LineHarnessError'
  }
}
