import { createHmac, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { type AppConfig, SERVICE_LIMITS } from "../config.js";
import { type SnapshotStore, storageOperation } from "../storage/types.js";
import { ServiceError } from "./errors.js";
import { type Clock, type Reporter, reportDiagnostic, systemClock } from "./runtime.js";

export interface ClientAddress {
  readonly remoteAddress?: string;
  readonly forwardedFor?: string | readonly string[];
}

interface ClientLimitOptions {
  readonly config: Pick<AppConfig, "rateLimitSalt" | "cacheNamespace">;
  readonly store: SnapshotStore;
  readonly isVercel?: boolean;
  readonly clock?: Clock;
  readonly report?: Reporter;
}

function canonicalAddress(value: string): string | null {
  if (isIP(value) === 4) {
    return value;
  }
  if (isIP(value) !== 6 || value.includes("%")) {
    return null;
  }
  const host = new URL(`http://[${value}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/u.exec(host);
  if (mapped?.[1] !== undefined && mapped[2] !== undefined) {
    const high = Number.parseInt(mapped[1], 16);
    const low = Number.parseInt(mapped[2], 16);
    return `${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`;
  }
  return host;
}

export async function checkClientLimit(
  client: ClientAddress,
  options: ClientLimitOptions,
): Promise<void> {
  const clock = options.clock ?? systemClock;
  const report = options.report ?? reportDiagnostic;
  const onVercel = options.isVercel ?? process.env.VERCEL === "1";
  const raw = onVercel ? client.forwardedFor : client.remoteAddress;
  const address = typeof raw === "string" ? canonicalAddress(raw.trim()) : null;
  if (address === null) {
    report({ event: "CLIENT_IDENTITY_UNKNOWN" });
  }
  const hash = createHmac("sha256", options.config.rateLimitSalt)
    .update(address ?? "unknown")
    .digest("hex");
  const result = await storageOperation(
    () =>
      options.store.consumeWindow(
        `${options.config.cacheNamespace}:client:v1:${hash}`,
        randomUUID(),
        SERVICE_LIMITS.clientRequests,
        SERVICE_LIMITS.windowMs,
        SERVICE_LIMITS.budgetTtlMs,
      ),
    report,
  );
  if (!result.allowed) {
    throw new ServiceError("client_limit", Math.max(1, result.retryAt - clock.now()));
  }
}
