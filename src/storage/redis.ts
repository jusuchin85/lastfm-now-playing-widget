import { Redis } from '@upstash/redis'
import { type AppConfig, SERVICE_LIMITS } from '../config.js'
import { parseStoredSnapshot } from '../lastfm/normalise.js'
import { ServiceError } from '../service/errors.js'
import {
  type Clock,
  type Reporter,
  reportDiagnostic,
  systemClock,
  withDeadline,
} from '../service/runtime.js'
import type { Snapshot } from '../shared/model.js'
import { redisScripts } from './scripts.js'
import {
  type SnapshotStore,
  storageOperation,
  type WindowGuard,
  type WindowResult,
} from './types.js'

interface RedisStoreOptions {
  readonly clock?: Clock
  readonly report?: Reporter
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError('Expected a non-negative storage integer.')
  }
  return value
}

function positive(value: number): void {
  if (integer(value) === 0) {
    throw new RangeError('Expected a positive storage duration or limit.')
  }
}

function ownership(value: unknown): boolean {
  if (value !== 0 && value !== 1) {
    throw new TypeError('Unexpected storage ownership response.')
  }
  return value === 1
}

export function createRedisStore(
  config: Pick<AppConfig, 'redisRestUrl' | 'redisRestToken'>,
  options: RedisStoreOptions = {},
): SnapshotStore {
  const clock = options.clock ?? systemClock
  const report = options.report ?? reportDiagnostic
  let syncToken: string | undefined
  const checked = <T>(operation: () => Promise<T>): Promise<T> =>
    storageOperation(operation, report)

  async function run<T>(
    operation: (redis: Redis) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    return withDeadline(
      SERVICE_LIMITS.redisTimeoutMs,
      async (requestSignal) => {
        const redis = new Redis({
          url: config.redisRestUrl,
          token: config.redisRestToken,
          automaticDeserialization: false,
          enableAutoPipelining: false,
          enableTelemetry: false,
        })
        redis.readYourWritesSyncToken = syncToken
        // The SDK has no redirect option. Its middleware retains command encoding but
        // replaces the default retrying transport with one fixed-endpoint request.
        redis.use<unknown>(async (request) => {
          requestSignal.throwIfAborted()
          if (
            !Array.isArray(request.body) ||
            (request.path?.length ?? 0) !== 0
          ) {
            throw new TypeError('Unexpected Redis command shape.')
          }
          const response = await fetch(
            config.redisRestUrl.replace(/\/$/u, ''),
            {
              method: 'POST',
              body: JSON.stringify(request.body),
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${config.redisRestToken}`,
                'upstash-sync-token': redis.readYourWritesSyncToken ?? '',
              },
              cache: 'no-store',
              redirect: 'error',
              signal: requestSignal,
            },
          )
          requestSignal.throwIfAborted()
          if (!response.ok) {
            throw new Error('Redis request failed.')
          }
          const body: unknown = await response.json()
          requestSignal.throwIfAborted()
          if (
            typeof body !== 'object' ||
            body === null ||
            !('result' in body) ||
            'error' in body
          ) {
            throw new TypeError('Unexpected Redis response envelope.')
          }
          redis.readYourWritesSyncToken =
            response.headers.get('upstash-sync-token') ?? ''
          return { result: body.result }
        })
        const result = await operation(redis)
        requestSignal.throwIfAborted()
        syncToken = redis.readYourWritesSyncToken
        return result
      },
      () => new Error('Redis operation exceeded its deadline.'),
      signal,
    )
  }

  return {
    async getSnapshot(key, signal) {
      return checked(async () => {
        const value = await run((redis) => redis.get<unknown>(key), signal)
        if (value === null) {
          return null
        }
        if (typeof value !== 'string') {
          throw new TypeError('Unexpected stored snapshot type.')
        }
        const snapshot = parseStoredSnapshot(value)
        return Date.parse(snapshot.expiresAt) <= clock.now() ? null : snapshot
      })
    },

    async acquireRefreshLock(key, token, leaseMs) {
      return checked(async () => {
        positive(leaseMs)
        if (token === '') {
          throw new TypeError('A refresh lock requires an ownership token.')
        }
        const result = await run((redis) =>
          redis.set(key, token, { nx: true, px: leaseMs }),
        )
        if (result !== 'OK' && result !== null) {
          throw new TypeError('Unexpected lock acquisition response.')
        }
        return result === 'OK'
      })
    },

    async releaseRefreshLock(key, token) {
      return checked(async () =>
        ownership(
          await run((redis) =>
            redis.eval(redisScripts.release, [key], [token]),
          ),
        ),
      )
    },

    async publishSnapshotIfOwner(
      lockKey,
      token,
      snapshotKey,
      snapshot: Snapshot,
    ) {
      return checked(async () => {
        const validated = parseStoredSnapshot(JSON.stringify(snapshot))
        const serialised = JSON.stringify(validated)
        return ownership(
          await run((redis) =>
            redis.eval(
              redisScripts.publish,
              [lockKey, snapshotKey],
              [token, serialised, Date.parse(validated.expiresAt)],
            ),
          ),
        )
      })
    },

    async deleteSnapshotIfOwner(lockKey, token, snapshotKey) {
      return checked(async () =>
        ownership(
          await run((redis) =>
            redis.eval(redisScripts.discard, [lockKey, snapshotKey], [token]),
          ),
        ),
      )
    },

    async consumeWindow(
      key: string,
      requestId: string,
      limit: number,
      windowMs: number,
      ttlMs: number,
      guard: WindowGuard = {},
    ): Promise<WindowResult> {
      return checked(async () => {
        for (const value of [limit, windowMs, ttlMs]) {
          positive(value)
        }
        if (ttlMs < windowMs || requestId === '' || guard.lock?.token === '') {
          throw new TypeError('Invalid budget reservation or ownership guard.')
        }
        const result: unknown = await run((redis) =>
          redis.eval(
            redisScripts.consumeWindow,
            [key, guard.lock?.key ?? key, ...(guard.cooldownKeys ?? [])],
            [limit, windowMs, ttlMs, requestId, guard.lock?.token ?? ''],
          ),
        )
        if (!Array.isArray(result) || result.length !== 2) {
          throw new TypeError('Unexpected budget response shape.')
        }
        if (result[0] === -1 && result[1] === 0) {
          throw new ServiceError('refresh_busy', 1000)
        }
        if (result[0] === 1 && result[1] === 0) {
          return { allowed: true, retryAt: null }
        }
        const remaining = integer(result[1])
        if (result[0] !== 0 || remaining <= 0) {
          throw new TypeError('Unexpected budget response.')
        }
        // Use Redis's remaining delay, not its wall clock, for the caller's retry deadline.
        return { allowed: false, retryAt: integer(clock.now() + remaining) }
      })
    },

    async getCooldown(key) {
      return checked(async () => {
        const remaining = integer(
          await run((redis) => redis.eval(redisScripts.getCooldown, [key], [])),
        )
        return remaining === 0 ? null : integer(clock.now() + remaining)
      })
    },

    async setCooldown(key, retryAt) {
      return checked(async () => {
        const duration = Math.ceil(retryAt - clock.now())
        positive(duration)
        const result = await run((redis) =>
          redis.eval(redisScripts.setCooldown, [key], [duration]),
        )
        if (result !== 1) {
          throw new TypeError('Unexpected cooldown update response.')
        }
      })
    },
  }
}
