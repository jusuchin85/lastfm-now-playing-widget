import { LASTFM_REQUEST, SERVICE_LIMITS } from "../config.js";
import { ServiceError } from "../service/errors.js";
import {
  type Clock,
  type Reporter,
  reportDiagnostic,
  systemClock,
  withDeadline,
} from "../service/runtime.js";
import type { Snapshot } from "../shared/model.js";
import { InvalidRequestError, parseRecentOptions } from "../shared/options.js";
import { deriveCachePolicy, normaliseRecentTracks } from "./normalise.js";

export interface LastfmClientOptions {
  readonly apiKey: string;
  readonly fetch?: typeof fetch;
  readonly clock?: Clock;
  readonly report?: Reporter;
}

export function parseRetryAfter(value: string | null, now: number): number | null {
  if (value === null) {
    return null;
  }
  if (/^[0-9]+$/u.test(value)) {
    const milliseconds = Number(value) * 1000;
    return Number.isSafeInteger(milliseconds) && milliseconds <= 8_640_000_000_000_000 - now
      ? milliseconds
      : null;
  }
  if (!/^[A-Za-z]{3}, /u.test(value)) {
    return null;
  }
  const date = Date.parse(value);
  return Number.isFinite(date) && date > now ? date - now : null;
}

async function readJson(response: Response): Promise<unknown> {
  if (response.body === null) {
    throw new ServiceError("upstream_invalid");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > SERVICE_LIMITS.maxUpstreamBytes) {
        throw new ServiceError("upstream_invalid");
      }
      chunks.push(value);
    }
  } catch (error) {
    throw error instanceof ServiceError ? error : new ServiceError("upstream_transient");
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new ServiceError("upstream_invalid");
  }
}

function checkEnvelope(body: unknown, retryAfterMs: number | null): void {
  if (typeof body !== "object" || body === null || !("error" in body)) {
    return;
  }
  const code = body.error;
  if (typeof code !== "number" || !Number.isSafeInteger(code) || code < 0) {
    throw new ServiceError("upstream_invalid");
  }
  if (code === 29) {
    throw new ServiceError(
      "upstream_rate_limit",
      Math.max(SERVICE_LIMITS.rateLimitCooldownMs, retryAfterMs ?? 0),
      code,
    );
  }
  if (code === 11 || code === 16) {
    throw new ServiceError("upstream_transient", retryAfterMs, code);
  }
  if (code === 4 || code === 10 || code === 26) {
    throw new ServiceError("operator", null, code);
  }
  throw new ServiceError("upstream_invalid", null, code);
}

export async function fetchRecentTracks(
  user: string,
  options: LastfmClientOptions,
): Promise<Snapshot> {
  parseRecentOptions(`/?${new URLSearchParams({ user })}`);
  if (options.apiKey.trim() === "") {
    throw new ServiceError("operator");
  }
  const clock = options.clock ?? systemClock;
  const report = options.report ?? reportDiagnostic;
  const fetcher = options.fetch ?? globalThis.fetch;
  const startedAt = clock.now();
  const url = new URL(LASTFM_REQUEST.url);
  url.search = new URLSearchParams({
    method: LASTFM_REQUEST.method,
    user,
    api_key: options.apiKey,
    format: LASTFM_REQUEST.format,
    extended: LASTFM_REQUEST.extended,
    page: LASTFM_REQUEST.page,
    limit: String(LASTFM_REQUEST.limit),
  }).toString();

  try {
    return await withDeadline(
      SERVICE_LIMITS.lastfmTimeoutMs,
      async (signal) => {
        let response: Response;
        try {
          response = await fetcher(url, {
            method: "GET",
            redirect: "manual",
            signal,
            cache: "no-store",
            headers: { Accept: "application/json" },
          });
        } catch {
          throw new ServiceError("upstream_transient");
        }
        signal.throwIfAborted();
        const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"), clock.now());
        if (response.status === 429) {
          throw new ServiceError(
            "upstream_rate_limit",
            Math.max(SERVICE_LIMITS.rateLimitCooldownMs, retryAfterMs ?? 0),
          );
        }
        if (response.status >= 500) {
          throw new ServiceError("upstream_transient", retryAfterMs);
        }
        if (response.status >= 300 && response.status < 400) {
          throw new ServiceError("upstream_invalid");
        }
        const body = await readJson(response);
        signal.throwIfAborted();
        checkEnvelope(body, retryAfterMs);
        if (!response.ok) {
          throw new ServiceError("upstream_invalid");
        }
        const fetchedAt = clock.now();
        const policy = deriveCachePolicy(response.headers, fetchedAt, startedAt, report);
        const snapshot = normaliseRecentTracks(body, user, fetchedAt, policy, report);
        report({ event: "LASTFM_FETCHED", durationMs: fetchedAt - startedAt });
        return snapshot;
      },
      () => new ServiceError("upstream_transient"),
    );
  } catch (error) {
    if (error instanceof InvalidRequestError) {
      throw error;
    }
    const failure = error instanceof ServiceError ? error : new ServiceError("internal");
    report({
      event: "LASTFM_FAILED",
      durationMs: clock.now() - startedAt,
      ...(failure.providerCode === null ? {} : { providerCode: failure.providerCode }),
    });
    throw failure;
  }
}
