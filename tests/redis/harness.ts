import { randomUUID } from "node:crypto";
import { Redis } from "@upstash/redis";
import type { Clock } from "../../src/service/runtime.js";
import { createRedisStore } from "../../src/storage/redis.js";
import type { SnapshotStore, WindowGuard } from "../../src/storage/types.js";

export interface RedisTestHarness {
  readonly prefix: string;
  readonly rawClient: Redis;
  readonly storeA: SnapshotStore;
  readonly storeB: SnapshotStore;
  readonly trackedKeys: ReadonlySet<string>;
  key(suffix: string): string;
  pttl(key: string): Promise<number>;
  cleanup(): Promise<void>;
}

export function requireRedisTestCredentials(env: NodeJS.ProcessEnv = process.env): {
  redisRestUrl: string;
  redisRestToken: string;
} {
  const redisRestUrl = env.TEST_UPSTASH_REDIS_REST_URL?.trim() ?? "";
  const redisRestToken = env.TEST_UPSTASH_REDIS_REST_TOKEN?.trim() ?? "";
  if (redisRestUrl.length === 0 || redisRestToken.length === 0) {
    throw new Error(
      "Real Redis integration tests require TEST_UPSTASH_REDIS_REST_URL and TEST_UPSTASH_REDIS_REST_TOKEN pointing at a dedicated disposable test database.",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(redisRestUrl);
  } catch {
    throw new Error("TEST_UPSTASH_REDIS_REST_URL must be a valid HTTPS URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("TEST_UPSTASH_REDIS_REST_URL must use HTTPS.");
  }
  const prodUrl = env.UPSTASH_REDIS_REST_URL?.trim();
  if (prodUrl !== undefined && prodUrl.length > 0) {
    let prodParsed: URL | null = null;
    try {
      prodParsed = new URL(prodUrl);
    } catch {
      prodParsed = null;
    }
    if (
      prodParsed === null ||
      prodParsed.origin === parsed.origin ||
      prodParsed.href === parsed.href
    ) {
      throw new Error(
        "TEST_UPSTASH_REDIS_REST_URL must not match UPSTASH_REDIS_REST_URL; use a disposable test database.",
      );
    }
  }
  return { redisRestUrl: parsed.href, redisRestToken };
}

function trackStore(inner: SnapshotStore, keys: Set<string>): SnapshotStore {
  return {
    getSnapshot(key, signal) {
      keys.add(key);
      return inner.getSnapshot(key, signal);
    },
    acquireRefreshLock(key, token, leaseMs) {
      keys.add(key);
      return inner.acquireRefreshLock(key, token, leaseMs);
    },
    releaseRefreshLock(key, token) {
      keys.add(key);
      return inner.releaseRefreshLock(key, token);
    },
    publishSnapshotIfOwner(lockKey, token, snapshotKey, snapshot) {
      keys.add(lockKey);
      keys.add(snapshotKey);
      return inner.publishSnapshotIfOwner(lockKey, token, snapshotKey, snapshot);
    },
    deleteSnapshotIfOwner(lockKey, token, snapshotKey) {
      keys.add(lockKey);
      keys.add(snapshotKey);
      return inner.deleteSnapshotIfOwner(lockKey, token, snapshotKey);
    },
    consumeWindow(
      key: string,
      requestId: string,
      limit: number,
      windowMs: number,
      ttlMs: number,
      guard?: WindowGuard,
    ) {
      keys.add(key);
      if (guard?.lock !== undefined) {
        keys.add(guard.lock.key);
      }
      for (const cooldownKey of guard?.cooldownKeys ?? []) {
        keys.add(cooldownKey);
      }
      return inner.consumeWindow(key, requestId, limit, windowMs, ttlMs, guard);
    },
    getCooldown(key) {
      keys.add(key);
      return inner.getCooldown(key);
    },
    setCooldown(key, retryAt) {
      keys.add(key);
      return inner.setCooldown(key, retryAt);
    },
  };
}

export function createRedisTestHarness(clock: Clock): RedisTestHarness {
  const credentials = requireRedisTestCredentials();
  const prefix = `lfm:test:${randomUUID()}`;
  const keys = new Set<string>();
  const rawClient = new Redis({
    url: credentials.redisRestUrl,
    token: credentials.redisRestToken,
    automaticDeserialization: false,
    enableAutoPipelining: false,
    enableTelemetry: false,
  });

  return {
    prefix,
    rawClient,
    storeA: trackStore(createRedisStore(credentials, { clock, report: () => {} }), keys),
    storeB: trackStore(createRedisStore(credentials, { clock, report: () => {} }), keys),
    trackedKeys: keys,
    key(suffix: string): string {
      const fullKey = `${prefix}:${suffix}`;
      keys.add(fullKey);
      return fullKey;
    },
    async pttl(key: string): Promise<number> {
      const result = await rawClient.pttl(key);
      return Number(result);
    },
    async cleanup(): Promise<void> {
      const toDelete = [...keys];
      keys.clear();
      if (toDelete.length > 0) {
        await rawClient.del(...toDelete);
      }
    },
  };
}
