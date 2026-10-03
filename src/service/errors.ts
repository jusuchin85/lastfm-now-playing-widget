const failures = {
  upstream_rate_limit: {
    code: "UPSTREAM_UNAVAILABLE",
    status: 503,
    message: "Last.fm is temporarily rate limited.",
  },
  upstream_transient: {
    code: "UPSTREAM_UNAVAILABLE",
    status: 503,
    message: "Last.fm is temporarily unavailable.",
  },
  upstream_invalid: {
    code: "UPSTREAM_INVALID_RESPONSE",
    status: 502,
    message: "Last.fm returned an invalid or inaccessible response.",
  },
  operator: {
    code: "SERVICE_UNAVAILABLE",
    status: 503,
    message: "The listening service requires operator attention.",
  },
  storage: {
    code: "SERVICE_UNAVAILABLE",
    status: 503,
    message: "Shared storage is unavailable.",
  },
  refresh_busy: {
    code: "UPSTREAM_UNAVAILABLE",
    status: 503,
    message: "A listening-data refresh is already in progress. Try again shortly.",
  },
  upstream_budget: {
    code: "UPSTREAM_UNAVAILABLE",
    status: 503,
    message: "The shared upstream request budget is temporarily unavailable.",
  },
  client_limit: {
    code: "CLIENT_RATE_LIMITED",
    status: 429,
    message: "Too many widget requests. Try again shortly.",
  },
  maintenance: {
    code: "SERVICE_UNAVAILABLE",
    status: 503,
    message: "The listening service is disabled.",
  },
  render_limit: {
    code: "RENDER_LIMIT_EXCEEDED",
    status: 500,
    message: "The widget exceeds the image rendering limit.",
  },
  internal: {
    code: "INTERNAL_ERROR",
    status: 500,
    message: "The listening service encountered an unexpected error.",
  },
} as const;

export type FailureKind = keyof typeof failures;

export class ServiceError extends Error {
  readonly code;
  readonly status;
  readonly retryAfterSeconds: number | null;

  constructor(
    readonly kind: FailureKind,
    retryAfterMs: number | null = null,
    readonly providerCode: number | null = null,
  ) {
    const failure = failures[kind];
    super(failure.message);
    this.name = "ServiceError";
    this.code = failure.code;
    this.status = failure.status;
    this.retryAfterSeconds =
      retryAfterMs === null ? null : Math.max(1, Math.ceil(retryAfterMs / 1000));
  }
}
