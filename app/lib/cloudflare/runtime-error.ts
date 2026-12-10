/** A failed request to a user-owned workspace runtime; isolated from `client.ts` so root React Query config stays light. */
export class UserRuntimeRequestError extends Error {
  readonly retryable: boolean;

  constructor(
    message: string,
    readonly status: number | undefined,
    retryable?: boolean,
  ) {
    super(message);
    this.name = 'UserRuntimeRequestError';
    this.retryable = retryable ?? (status === undefined || status === 408 || status === 429 || status >= 500);
  }
}
