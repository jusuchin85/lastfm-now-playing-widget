import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppConfig } from '../../src/config.js'
import { ServiceError } from '../../src/service/errors.js'
import {
  getRecentSnapshot,
  getWidgetData,
  type RecentDependencies,
  snapshotKeys,
} from '../../src/service/recent.js'
import type { Snapshot } from '../../src/shared/model.js'
import { FakeClock, FIXED_TIME } from '../helpers/fake-clock.js'
import { FakeStore } from '../helpers/fake-store.js'
import { serviceConfig, syntheticSnapshot } from '../helpers/service-fixture.js'

afterEach(() => vi.useRealTimers())

function context(overrides: Partial<AppConfig> = {}) {
  const clock = new FakeClock()
  const store = new FakeStore(clock)
  const provider = vi.fn<(user: string) => Promise<Snapshot>>(async (user) =>
    syntheticSnapshot(clock, user),
  )
  const report = vi.fn()
  const config = serviceConfig(overrides)
  const dependencies: RecentDependencies = {
    config,
    store,
    clock,
    provider,
    report,
    isVercel: false,
  }
  const request = (
    url = '/widget.svg?user=demo',
    kind: 'recent' | 'widget' = 'widget',
    deps = dependencies,
  ) =>
    getWidgetData({ url, kind, client: { remoteAddress: '192.0.2.10' } }, deps)
  return { clock, store, provider, report, config, dependencies, request }
}

function useControlledTimers(clock: FakeClock): void {
  vi.useFakeTimers()
  vi.setSystemTime(FIXED_TIME)
  vi.spyOn(clock, 'now').mockImplementation(() => Date.now())
}

describe('shared widget data', () => {
  it('returns current plus ten completed records, independently of image format and options', async () => {
    const { request, provider } = context()
    const initial = await request()
    expect(initial.data).toMatchObject({
      state: 'playing',
      requestedCount: 10,
      lastSeenPlaying: null,
      profileUrl: 'https://www.last.fm/user/demo',
    })
    expect(initial.data.nowPlaying).not.toBeNull()
    expect(initial.data.recentTracks).toHaveLength(10)
    for (const [url, kind, count] of [
      ['/widget.png?user=demo&count=1&theme=light&width=320', 'widget', 1],
      ['/widget.svg?user=demo&count=20&theme=dark&width=800', 'widget', 20],
      ['/api/recent?user=demo&count=20', 'recent', 20],
      ['/embed?user=demo&count=1&theme=light', 'widget', 1],
    ] as const) {
      const result = await request(url, kind)
      expect(result.data.recentTracks).toHaveLength(count)
      expect(result.data.fetchedAt).toBe(initial.data.fetchedAt)
      expect(result.data.freshUntil).toBe(initial.data.freshUntil)
      expect(result.data.expiresAt).toBe(initial.data.expiresAt)
    }
    expect(provider).toHaveBeenCalledExactlyOnceWith('demo')
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(['idle', 'empty'] as const)(
    'represents %s data without inventing a current track',
    async (state) => {
      const { request, provider, clock } = context()
      provider.mockResolvedValueOnce(syntheticSnapshot(clock, 'demo', state))
      expect((await request()).data).toMatchObject({
        state,
        nowPlaying: null,
        lastSeenPlaying: null,
        warning: null,
      })
    },
  )

  it('isolates case-preserved usernames and does not refetch a fresh account', async () => {
    const { request, provider } = context()
    for (const user of ['demo', 'Demo', 'other', 'demo']) {
      expect((await request(`/?user=${user}`)).data.user).toBe(user)
    }
    expect(provider.mock.calls.map(([user]) => user)).toEqual([
      'demo',
      'Demo',
      'other',
    ])
  })

  it('builds snapshot keys independent of presentation and upstream budgets independent of namespace', () => {
    const config = serviceConfig()
    const first = snapshotKeys('demo', config)
    const otherNamespace = snapshotKeys('demo', {
      ...config,
      cacheNamespace: 'preview',
    })
    expect(first.snapshot).toMatch(/^fixture-v1:snapshot:v1:[a-f0-9]{64}$/u)
    expect(first.snapshot).not.toBe(otherNamespace.snapshot)
    expect(first.upstreamBudget).toBe(otherNamespace.upstreamBudget)
    expect(first.upstreamCooldown).toBe(otherNamespace.upstreamCooldown)
    expect(snapshotKeys('Demo', config).snapshot).not.toBe(first.snapshot)
    expect(
      snapshotKeys('demo', { ...config, lastfmApiKey: 'other-synthetic-key' })
        .upstreamBudget,
    ).not.toBe(first.upstreamBudget)
  })

  it.each([
    ['/?user=demo&count=0', 'widget'],
    ['/?user=demo&count=21', 'widget'],
    ['/?user=demo&theme=light', 'recent'],
    ['/?user=demo&user=other', 'widget'],
    ['/?user=demo%26other', 'widget'],
    [`/${'x'.repeat(2048)}?user=demo`, 'widget'],
  ] as const)(
    'rejects invalid request %s before storage or provider access',
    async (url, kind) => {
      const { request, store, provider } = context()
      const limit = vi.spyOn(store, 'consumeWindow')
      const read = vi.spyOn(store, 'getSnapshot')
      await expect(request(url, kind)).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
      })
      expect(limit).not.toHaveBeenCalled()
      expect(read).not.toHaveBeenCalled()
      expect(provider).not.toHaveBeenCalled()
    },
  )

  it('does no storage or provider work in maintenance mode', async () => {
    const { request, store, provider } = context({ serviceEnabled: false })
    const consume = vi.spyOn(store, 'consumeWindow')
    await expect(request()).rejects.toMatchObject({
      kind: 'maintenance',
      status: 503,
    })
    expect(consume).not.toHaveBeenCalled()
    expect(provider).not.toHaveBeenCalled()
  })
})

describe('freshness and retention', () => {
  it('returns fresh data just before the deadline and clears active playback exactly at it', async () => {
    const { request, clock, provider } = context()
    const initial = await request()
    clock.advance(29_999)
    expect((await request()).data.state).toBe('playing')
    expect(provider).toHaveBeenCalledTimes(1)
    provider.mockRejectedValue(new ServiceError('upstream_transient'))
    clock.advance(1)
    const stale = await request()
    expect(stale.cacheable).toBe(false)
    expect(stale.data).toMatchObject({
      state: 'stale',
      nowPlaying: null,
      lastSeenPlaying: initial.data.nowPlaying,
      fetchedAt: initial.data.fetchedAt,
      freshUntil: initial.data.freshUntil,
      expiresAt: initial.data.expiresAt,
    })
    clock.advance(1)
    expect((await request()).data.state).toBe('stale')
    expect(provider).toHaveBeenCalledTimes(2)
    clock.advance(269_998)
    expect((await request()).data.state).toBe('stale')
    clock.advance(1)
    await expect(request()).rejects.toMatchObject({ status: 503 })
  })

  it('replaces a successful current-to-idle transition without keeping a last-seen track', async () => {
    const { request, clock, provider } = context()
    await request()
    clock.advance(30_000)
    provider.mockResolvedValueOnce(syntheticSnapshot(clock, 'demo', 'idle'))
    expect((await request()).data).toMatchObject({
      state: 'idle',
      nowPlaying: null,
      lastSeenPlaying: null,
      fetchedAt: '2026-10-01T00:00:30.000Z',
    })
  })

  it.each(['upstream_invalid', 'operator'] as const)(
    'discards retained data on %s errors',
    async (kind) => {
      const { request, provider, clock, store, config } = context()
      await request()
      clock.advance(30_000)
      provider.mockRejectedValue(new ServiceError(kind, null, 999))
      await expect(request()).rejects.toMatchObject({ kind })
      expect(
        await store.getSnapshot(snapshotKeys('demo', config).snapshot),
      ).toBeNull()
    },
  )

  it('discards retained data when the provider returns a different account', async () => {
    const { request, clock, provider, store, config } = context()
    await request()
    clock.advance(30_000)
    provider.mockResolvedValueOnce(syntheticSnapshot(clock, 'other'))
    await expect(request()).rejects.toMatchObject({ kind: 'upstream_invalid' })
    expect(
      await store.getSnapshot(snapshotKeys('demo', config).snapshot),
    ).toBeNull()
    provider.mockRejectedValueOnce(new ServiceError('upstream_transient'))
    await expect(request()).rejects.toMatchObject({
      kind: 'upstream_transient',
    })
  })

  it('serves non-cacheable successes once and clears an older retained snapshot', async () => {
    const { request, clock, provider, store, config } = context()
    await request()
    clock.advance(30_000)
    provider.mockImplementation(async (user) => {
      const snapshot = syntheticSnapshot(clock, user)
      return { ...snapshot, cacheable: false, expiresAt: snapshot.freshUntil }
    })
    const result = await request()
    expect(result.cacheable).toBe(false)
    expect(result.data.state).toBe('playing')
    expect(
      await store.getSnapshot(snapshotKeys('demo', config).snapshot),
    ).toBeNull()
    await request()
    expect(provider).toHaveBeenCalledTimes(3)
    provider.mockRejectedValueOnce(new ServiceError('upstream_transient'))
    await expect(request()).rejects.toMatchObject({
      kind: 'upstream_transient',
    })
  })

  it('does not reuse stale data when upstream policy prohibits retention', async () => {
    const { request, provider, clock } = context()
    const first = syntheticSnapshot(clock)
    provider.mockResolvedValueOnce({ ...first, expiresAt: first.freshUntil })
    await request()
    clock.advance(30_000)
    provider.mockRejectedValueOnce(new ServiceError('upstream_transient'))
    await expect(request()).rejects.toMatchObject({
      kind: 'upstream_transient',
    })
  })

  it('does not turn an unexpected programming error into stale success', async () => {
    const { request, provider, clock, report } = context()
    await request()
    clock.advance(30_000)
    provider.mockRejectedValueOnce(new Error('private-unexpected-detail'))
    await expect(request()).rejects.toMatchObject({
      kind: 'internal',
      status: 500,
    })
    expect(JSON.stringify(report.mock.calls)).not.toContain(
      'private-unexpected-detail',
    )
  })
})

describe('refresh ownership', () => {
  it('coalesces twenty cold requests across two service/store instances', async () => {
    const { clock, provider, dependencies, request, store } = context()
    useControlledTimers(clock)
    const gate = Promise.withResolvers<Snapshot>()
    provider.mockReturnValueOnce(gate.promise)
    const second = { ...dependencies, store: store.fork() }
    const requests = Array.from({ length: 20 }, (_, index) =>
      request('/?user=demo', 'widget', index % 2 ? second : dependencies),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(provider).toHaveBeenCalledTimes(1)
    gate.resolve(syntheticSnapshot(clock))
    await vi.advanceTimersByTimeAsync(250)
    const results = await Promise.all(requests)
    expect(results.every((result) => result.data.state === 'playing')).toBe(
      true,
    )
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('rechecks after lock acquisition to avoid a fetch after another owner publishes', async () => {
    const { store, clock, request, provider } = context()
    vi.spyOn(store, 'getSnapshot')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(syntheticSnapshot(clock))
    expect((await request()).data.state).toBe('playing')
    expect(provider).not.toHaveBeenCalled()
  })

  it('returns explicitly stale data immediately while another worker refreshes', async () => {
    const { request, clock, store, config, provider } = context()
    const first = await request()
    clock.advance(30_000)
    await store.acquireRefreshLock(
      snapshotKeys('demo', config).lock,
      'other-owner',
      8000,
    )
    const result = await request()
    expect(result.data).toMatchObject({
      state: 'stale',
      nowPlaying: null,
      lastSeenPlaying: first.data.nowPlaying,
    })
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('bounds cold contention at 4500 ms and never fetches around a live owner', async () => {
    const { request, clock, store, config, provider } = context()
    useControlledTimers(clock)
    await store.acquireRefreshLock(
      snapshotKeys('demo', config).lock,
      'crashed-owner',
      8000,
    )
    const result = request()
    const assertion = expect(result).rejects.toMatchObject({
      kind: 'refresh_busy',
      status: 503,
    })
    await vi.advanceTimersByTimeAsync(4500)
    await assertion
    expect(provider).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3500)
    expect((await request()).data.state).toBe('playing')
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it("keeps the contender deadline even if a poll's storage read stalls", async () => {
    const { clock, store, config, request, provider } = context()
    useControlledTimers(clock)
    const gate = Promise.withResolvers<Snapshot | null>()
    await store.acquireRefreshLock(
      snapshotKeys('demo', config).lock,
      'owner',
      8000,
    )
    const read = vi
      .spyOn(store, 'getSnapshot')
      .mockResolvedValueOnce(null)
      .mockReturnValueOnce(gate.promise)
    const result = request()
    const assertion = expect(result).rejects.toMatchObject({
      kind: 'refresh_busy',
    })
    await vi.advanceTimersByTimeAsync(4500)
    await assertion
    expect(read.mock.calls[1]?.[1]?.aborted).toBe(true)
    expect(provider).not.toHaveBeenCalled()
    gate.resolve(null)
  })

  it.each(['success', 'terminal'] as const)(
    'prevents a lost owner from overwriting or deleting newer data after %s',
    async (outcome) => {
      const { request, clock, store, config, provider } = context()
      const keys = snapshotKeys('demo', config)
      const old = syntheticSnapshot(clock)
      provider.mockImplementationOnce(async () => {
        clock.advance(8000)
        expect(
          await store.acquireRefreshLock(keys.lock, 'new-owner', 8000),
        ).toBe(true)
        await store.publishSnapshotIfOwner(
          keys.lock,
          'new-owner',
          keys.snapshot,
          syntheticSnapshot(clock),
        )
        if (outcome === 'terminal') throw new ServiceError('upstream_invalid')
        return old
      })
      await expect(request()).rejects.toMatchObject({ kind: 'refresh_busy' })
      expect((await store.getSnapshot(keys.snapshot))?.fetchedAt).toBe(
        '2026-10-01T00:00:08.000Z',
      )
      expect(await store.releaseRefreshLock(keys.lock, 'new-owner')).toBe(true)
    },
  )

  it('does not share a non-cacheable response with a cold contender', async () => {
    const { request, provider, clock, dependencies } = context()
    useControlledTimers(clock)
    const gate = Promise.withResolvers<Snapshot>()
    provider.mockReturnValueOnce(gate.promise)
    const owner = request()
    await vi.advanceTimersByTimeAsync(0)
    const contender = request('/widget.png?user=demo', 'widget', {
      ...dependencies,
      store: dependencies.store,
    })
    const assertion = expect(contender).rejects.toMatchObject({
      kind: 'refresh_busy',
    })
    await vi.advanceTimersByTimeAsync(0)
    const snapshot = syntheticSnapshot(clock)
    gate.resolve({
      ...snapshot,
      cacheable: false,
      expiresAt: snapshot.freshUntil,
    })
    expect((await owner).data.state).toBe('playing')
    await vi.advanceTimersByTimeAsync(4500)
    await assertion
    expect(provider).toHaveBeenCalledTimes(1)
  })
})

describe('shared budgets and cooldowns', () => {
  it('allows at most sixty attempts across preview namespaces sharing an API key', async () => {
    const { request, dependencies, provider, store } = context()
    const second = {
      ...dependencies,
      config: { ...dependencies.config, cacheNamespace: 'other-preview' },
      store: store.fork(),
    }
    for (let index = 0; index < 60; index++) {
      await request(
        `/?user=user${index}`,
        'widget',
        index % 2 ? second : dependencies,
      )
    }
    await expect(
      request('/?user=user60', 'widget', second),
    ).rejects.toMatchObject({
      kind: 'upstream_budget',
      retryAfterSeconds: 60,
    })
    expect(provider).toHaveBeenCalledTimes(60)
  })

  it('counts failed attempts against the same global budget', async () => {
    const { request, provider } = context()
    provider.mockRejectedValue(new ServiceError('upstream_transient'))
    for (let index = 0; index < 60; index++) {
      await expect(request(`/?user=user${index}`)).rejects.toMatchObject({
        kind: 'upstream_transient',
      })
    }
    await expect(request('/?user=user60')).rejects.toMatchObject({
      kind: 'upstream_budget',
    })
    expect(provider).toHaveBeenCalledTimes(60)
  })

  it.each([
    [null, 60_000],
    [30_000, 60_000],
    [90_000, 90_000],
  ] as const)(
    'honours the global cooldown floor and Retry-After %s across namespaces',
    async (retryAfter, cooldown) => {
      const { request, provider, dependencies, clock } = context()
      provider.mockRejectedValueOnce(
        new ServiceError('upstream_rate_limit', retryAfter, 29),
      )
      await expect(request()).rejects.toMatchObject({
        kind: 'upstream_rate_limit',
      })
      const other = {
        ...dependencies,
        config: { ...dependencies.config, cacheNamespace: 'preview' },
      }
      await expect(
        request('/?user=other', 'widget', other),
      ).rejects.toMatchObject({
        kind: 'upstream_budget',
        retryAfterSeconds: cooldown / 1000,
      })
      clock.advance(cooldown - 1)
      await expect(
        request('/?user=other', 'widget', other),
      ).rejects.toMatchObject({
        kind: 'upstream_budget',
      })
      clock.advance(1)
      expect((await request('/?user=other', 'widget', other)).data.state).toBe(
        'playing',
      )
      expect(provider).toHaveBeenCalledTimes(2)
    },
  )

  it('uses a per-user transient cooldown without blocking a different account', async () => {
    const { request, provider, clock } = context()
    await request()
    clock.advance(30_000)
    provider.mockRejectedValueOnce(new ServiceError('upstream_transient'))
    expect((await request()).data.state).toBe('stale')
    expect((await request('/?user=other')).data.state).toBe('playing')
    clock.advance(9999)
    expect((await request()).data.state).toBe('stale')
    expect(provider).toHaveBeenCalledTimes(3)
    clock.advance(1)
    expect((await request()).data.state).toBe('playing')
    expect(provider).toHaveBeenCalledTimes(4)
  })

  it('atomically honours a cooldown set just before the budget reservation', async () => {
    const { request, provider, store, clock, config } = context()
    const keys = snapshotKeys('demo', config)
    const consume = store.consumeWindow.bind(store)
    vi.spyOn(store, 'consumeWindow').mockImplementation(async (...args) => {
      if (args[0] === keys.upstreamBudget) {
        await store.setCooldown(keys.upstreamCooldown, clock.now() + 60_000)
      }
      return consume(...args)
    })
    await expect(request()).rejects.toMatchObject({ kind: 'upstream_budget' })
    expect(provider).not.toHaveBeenCalled()
  })

  it('makes no provider call when the refresh lease expires before reservation', async () => {
    const { request, provider, store, clock, config } = context()
    const key = snapshotKeys('demo', config).upstreamBudget
    const consume = store.consumeWindow.bind(store)
    vi.spyOn(store, 'consumeWindow').mockImplementation((...args) => {
      if (args[0] === key) clock.advance(8000)
      return consume(...args)
    })
    await expect(request()).rejects.toMatchObject({ kind: 'refresh_busy' })
    expect(provider).not.toHaveBeenCalled()
  })

  it('applies the origin client limit even to fresh cache hits', async () => {
    const { request, provider } = context()
    for (let index = 0; index < 120; index++) await request()
    await expect(request()).rejects.toMatchObject({
      kind: 'client_limit',
      status: 429,
    })
    expect(provider).toHaveBeenCalledTimes(1)
  })
})

describe('fail-closed storage', () => {
  it.each(['getSnapshot', 'acquireRefreshLock'] as const)(
    'makes no provider call if %s fails',
    async (method) => {
      const { request, provider, store, report } = context()
      vi.spyOn(store, method).mockRejectedValueOnce(
        new Error('private-storage-detail'),
      )
      await expect(request()).rejects.toMatchObject({
        kind: 'storage',
        status: 503,
      })
      expect(provider).not.toHaveBeenCalled()
      expect(JSON.stringify(report.mock.calls)).not.toContain(
        'private-storage-detail',
      )
    },
  )

  it('does not fetch if reservation fails, and still attempts an owner-only release', async () => {
    const { request, provider, store, config } = context()
    const key = snapshotKeys('demo', config).upstreamBudget
    const consume = store.consumeWindow.bind(store)
    vi.spyOn(store, 'consumeWindow').mockImplementation((...args) =>
      args[0] === key
        ? Promise.reject(new Error('private-reservation'))
        : consume(...args),
    )
    const release = vi.spyOn(store, 'releaseRefreshLock')
    await expect(request()).rejects.toMatchObject({ kind: 'storage' })
    expect(provider).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(1)
  })

  it.each(['publishSnapshotIfOwner', 'releaseRefreshLock'] as const)(
    'returns explicit unavailability after a completed fetch when %s fails',
    async (method) => {
      const { request, provider, store } = context()
      vi.spyOn(store, method).mockRejectedValueOnce(
        new Error('private-write-failure'),
      )
      await expect(request()).rejects.toMatchObject({
        kind: 'storage',
        status: 503,
      })
      expect(provider).toHaveBeenCalledTimes(1)
    },
  )

  it('does not return stale data if writing a failure cooldown fails', async () => {
    const { request, provider, clock, store } = context()
    await request()
    clock.advance(30_000)
    provider.mockRejectedValueOnce(new ServiceError('upstream_transient'))
    vi.spyOn(store, 'setCooldown').mockRejectedValueOnce(
      new Error('private-cooldown-failure'),
    )
    await expect(request()).rejects.toMatchObject({ kind: 'storage' })
  })

  it('does not return retained stale data if releasing the refresh owner fails', async () => {
    const { request, provider, clock, store } = context()
    await request()
    clock.advance(30_000)
    provider.mockRejectedValueOnce(new ServiceError('upstream_transient'))
    vi.spyOn(store, 'releaseRefreshLock').mockRejectedValueOnce(
      new Error('private-release-failure'),
    )
    await expect(request()).rejects.toMatchObject({ kind: 'storage' })
    expect(provider).toHaveBeenCalledTimes(2)
  })

  it('does not return stale data if terminal-error invalidation fails', async () => {
    const { request, provider, clock, store } = context()
    await request()
    clock.advance(30_000)
    provider.mockRejectedValueOnce(new ServiceError('upstream_invalid'))
    vi.spyOn(store, 'deleteSnapshotIfOwner').mockRejectedValueOnce(
      new Error('private-discard-failure'),
    )
    await expect(request()).rejects.toMatchObject({
      kind: 'storage',
      status: 503,
    })
    expect(provider).toHaveBeenCalledTimes(2)
  })

  it('rejects a wrong-user cached snapshot instead of leaking its data', async () => {
    const { request, provider, store, clock } = context()
    vi.spyOn(store, 'getSnapshot').mockResolvedValueOnce(
      syntheticSnapshot(clock, 'other'),
    )
    await expect(request()).rejects.toMatchObject({ kind: 'storage' })
    expect(provider).not.toHaveBeenCalled()
  })

  it('validates direct snapshot requests before any storage operation', async () => {
    const { dependencies, store } = context()
    const read = vi.spyOn(store, 'getSnapshot')
    await expect(
      getRecentSnapshot('invalid&user', dependencies),
    ).rejects.toMatchObject({
      status: 400,
    })
    expect(read).not.toHaveBeenCalled()
  })
})
