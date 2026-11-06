import { createHash, randomUUID } from 'node:crypto'
import { type AppConfig, SERVICE_LIMITS } from '../config.js'
import { fetchRecentTracks } from '../lastfm/client.js'
import { lastfmProfileUrl } from '../shared/links.js'
import type { Snapshot, WidgetData } from '../shared/model.js'
import {
  InvalidRequestError,
  parseRecentOptions,
  parseWidgetOptions,
} from '../shared/options.js'
import { type SnapshotStore, storageOperation } from '../storage/types.js'
import { type ClientAddress, checkClientLimit } from './client-limit.js'
import { ServiceError } from './errors.js'
import {
  type Clock,
  type Reporter,
  reportDiagnostic,
  sleep,
  systemClock,
  withDeadline,
} from './runtime.js'

export interface RecentDependencies {
  readonly config: AppConfig
  readonly store: SnapshotStore
  readonly provider?: (user: string) => Promise<Snapshot>
  readonly clock?: Clock
  readonly report?: Reporter
  readonly sleep?: (milliseconds: number) => Promise<void>
  readonly isVercel?: boolean
}

export interface RecentRequest {
  readonly url: string
  readonly kind: 'recent' | 'widget'
  readonly client: ClientAddress
}

export interface WidgetResult {
  readonly data: WidgetData
  readonly cacheable: boolean
}

export function snapshotKeys(
  user: string,
  config: Pick<AppConfig, 'cacheNamespace' | 'lastfmApiKey'>,
) {
  const userHash = createHash('sha256').update(user).digest('hex')
  const keyHash = createHash('sha256').update(config.lastfmApiKey).digest('hex')
  return {
    snapshot: `${config.cacheNamespace}:snapshot:v1:${userHash}`,
    lock: `${config.cacheNamespace}:refresh:v1:${userHash}`,
    userCooldown: `${config.cacheNamespace}:cooldown:v1:${userHash}`,
    upstreamBudget: `lastfm:budget:v1:${keyHash}`,
    upstreamCooldown: `lastfm:cooldown:v1:${keyHash}`,
  }
}

export async function getRecentSnapshot(
  user: string,
  dependencies: RecentDependencies,
): Promise<Snapshot> {
  parseRecentOptions(`/?${new URLSearchParams({ user })}`)
  if (!dependencies.config.serviceEnabled) {
    throw new ServiceError('maintenance')
  }
  const clock = dependencies.clock ?? systemClock
  const reporter = dependencies.report ?? reportDiagnostic
  const requestId = randomUUID()
  const report: Reporter = (event) => reporter({ ...event, requestId })
  const store = dependencies.store
  const keys = snapshotKeys(user, dependencies.config)
  const busy = () => new ServiceError('refresh_busy', 1000)
  const throughStore = <T>(operation: () => Promise<T>) =>
    storageOperation(operation, report)

  function retained(snapshot: Snapshot | null): Snapshot | null {
    if (snapshot !== null && (snapshot.user !== user || !snapshot.cacheable)) {
      report({ event: 'STORAGE_FAILED' })
      throw new ServiceError('storage')
    }
    return snapshot !== null && Date.parse(snapshot.expiresAt) > clock.now()
      ? snapshot
      : null
  }

  const fresh = (snapshot: Snapshot): boolean =>
    Date.parse(snapshot.freshUntil) > clock.now()

  let cached = retained(
    await throughStore(() => store.getSnapshot(keys.snapshot)),
  )
  if (cached !== null && fresh(cached)) {
    return cached
  }
  const token = randomUUID()
  const acquired = await throughStore(() =>
    store.acquireRefreshLock(keys.lock, token, SERVICE_LIMITS.lockLeaseMs),
  )
  if (!acquired) {
    const stale = retained(cached)
    if (stale !== null) {
      return stale
    }
    const nap = dependencies.sleep ?? sleep
    return withDeadline(
      SERVICE_LIMITS.contenderWaitMs,
      async (signal) => {
        const end = clock.now() + SERVICE_LIMITS.contenderWaitMs
        while (clock.now() < end) {
          await nap(Math.min(SERVICE_LIMITS.contenderPollMs, end - clock.now()))
          signal.throwIfAborted()
          if (clock.now() >= end) {
            break
          }
          const candidate = retained(
            await throughStore(() => store.getSnapshot(keys.snapshot, signal)),
          )
          if (candidate !== null) {
            return candidate
          }
        }
        throw busy()
      },
      busy,
    )
  }

  async function refreshOwned(): Promise<Snapshot> {
    // A previous owner can publish between our initial read and lock acquisition.
    cached = retained(
      await throughStore(() => store.getSnapshot(keys.snapshot)),
    )
    if (cached !== null && fresh(cached)) {
      return cached
    }
    const admission = await throughStore(() =>
      store.consumeWindow(
        keys.upstreamBudget,
        randomUUID(),
        SERVICE_LIMITS.upstreamAttempts,
        SERVICE_LIMITS.windowMs,
        SERVICE_LIMITS.budgetTtlMs,
        {
          lock: { key: keys.lock, token },
          cooldownKeys: [keys.upstreamCooldown, keys.userCooldown],
        },
      ),
    )
    if (!admission.allowed) {
      const stale = retained(cached)
      if (stale !== null) {
        return stale
      }
      throw new ServiceError(
        'upstream_budget',
        Math.max(1, admission.retryAt - clock.now()),
      )
    }

    let snapshot: Snapshot
    try {
      snapshot = await (dependencies.provider
        ? dependencies.provider(user)
        : fetchRecentTracks(user, {
            apiKey: dependencies.config.lastfmApiKey,
            clock,
            report,
          }))
      if (snapshot.user !== user) {
        throw new ServiceError('upstream_invalid')
      }
    } catch (error) {
      if (!(error instanceof ServiceError)) {
        throw new ServiceError('internal')
      }
      if (
        error.kind === 'upstream_rate_limit' ||
        error.kind === 'upstream_transient'
      ) {
        const global = error.kind === 'upstream_rate_limit'
        const duration = Math.max(
          global
            ? SERVICE_LIMITS.rateLimitCooldownMs
            : SERVICE_LIMITS.transientCooldownMs,
          (error.retryAfterSeconds ?? 0) * 1000,
        )
        await throughStore(() =>
          store.setCooldown(
            global ? keys.upstreamCooldown : keys.userCooldown,
            clock.now() + duration,
          ),
        )
        const stale = retained(cached)
        if (stale !== null) {
          return stale
        }
      } else if (
        error.kind === 'upstream_invalid' ||
        error.kind === 'operator'
      ) {
        if (
          !(await throughStore(() =>
            store.deleteSnapshotIfOwner(keys.lock, token, keys.snapshot),
          ))
        ) {
          throw busy()
        }
      }
      throw error
    }
    if (snapshot.cacheable) {
      if (
        !(await throughStore(() =>
          store.publishSnapshotIfOwner(
            keys.lock,
            token,
            keys.snapshot,
            snapshot,
          ),
        ))
      ) {
        throw busy()
      }
    } else if (
      !(await throughStore(() =>
        store.deleteSnapshotIfOwner(keys.lock, token, keys.snapshot),
      ))
    ) {
      throw busy()
    }
    return snapshot
  }
  let outcome: { ok: true; snapshot: Snapshot } | { ok: false; error: unknown }
  try {
    outcome = { ok: true, snapshot: await refreshOwned() }
  } catch (error) {
    outcome = { ok: false, error }
  }
  if (!(await throughStore(() => store.releaseRefreshLock(keys.lock, token)))) {
    throw busy()
  }
  if (!outcome.ok) {
    throw outcome.error
  }
  return outcome.snapshot
}

export async function getWidgetData(
  request: RecentRequest,
  dependencies: RecentDependencies,
): Promise<WidgetResult> {
  const options =
    request.kind === 'recent'
      ? parseRecentOptions(request.url)
      : parseWidgetOptions(request.url)
  if (!dependencies.config.serviceEnabled) {
    throw new ServiceError('maintenance')
  }
  const clock = dependencies.clock ?? systemClock
  const report = dependencies.report ?? reportDiagnostic
  try {
    await checkClientLimit(request.client, {
      config: dependencies.config,
      store: dependencies.store,
      clock,
      report,
      isVercel: dependencies.isVercel ?? process.env.VERCEL === '1',
    })
    const snapshot = await getRecentSnapshot(options.user, dependencies)
    if (clock.now() >= Date.parse(snapshot.expiresAt)) {
      throw new ServiceError('upstream_transient')
    }
    const details = {
      user: snapshot.user,
      profileUrl: lastfmProfileUrl(snapshot.user),
      requestedCount: options.count,
      recentTracks: snapshot.recentTracks.slice(0, options.count),
      fetchedAt: snapshot.fetchedAt,
      freshUntil: snapshot.freshUntil,
      expiresAt: snapshot.expiresAt,
    }
    if (clock.now() >= Date.parse(snapshot.freshUntil)) {
      return {
        cacheable: false,
        data: {
          ...details,
          state: 'stale',
          nowPlaying: null,
          lastSeenPlaying: snapshot.nowPlaying,
          warning:
            'Previously observed activity; the latest listening status is not confirmed.',
        },
      }
    }
    const data: WidgetData =
      snapshot.nowPlaying === null
        ? {
            ...details,
            state: snapshot.recentTracks.length === 0 ? 'empty' : 'idle',
            nowPlaying: null,
            lastSeenPlaying: null,
            warning: null,
          }
        : {
            ...details,
            state: 'playing',
            nowPlaying: snapshot.nowPlaying,
            lastSeenPlaying: null,
            warning: null,
          }
    return { data, cacheable: snapshot.cacheable }
  } catch (error) {
    report({ event: 'REFRESH_FAILED' })
    if (error instanceof ServiceError || error instanceof InvalidRequestError) {
      throw error
    }
    throw new ServiceError('internal')
  }
}
