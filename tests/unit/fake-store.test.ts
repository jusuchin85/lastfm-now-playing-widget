import { describe, expect, it } from 'vitest'
import { SERVICE_LIMITS } from '../../src/config.js'
import type { Snapshot } from '../../src/shared/model.js'
import { FakeClock, FIXED_TIME } from '../helpers/fake-clock.js'
import { FakeStore } from '../helpers/fake-store.js'

function snapshot(clock: FakeClock) {
  return {
    user: 'demo',
    nowPlaying: null,
    recentTracks: [
      {
        title: 'Synthetic Signal',
        artist: 'Fixture Ensemble',
        album: '',
        url: null,
        playedAt: FIXED_TIME,
      },
    ],
    fetchedAt: new Date(clock.now()).toISOString(),
    freshUntil: new Date(clock.now() + SERVICE_LIMITS.freshMs).toISOString(),
    expiresAt: new Date(clock.now() + SERVICE_LIMITS.retentionMs).toISOString(),
    cacheable: true,
  } satisfies Snapshot
}

describe('FakeStore ownership and snapshots', () => {
  it('returns no fabricated snapshot or cooldown on a miss', async () => {
    const store = new FakeStore(new FakeClock())
    expect(await store.getSnapshot('missing')).toBeNull()
    expect(await store.getCooldown('missing')).toBeNull()
    expect(await store.releaseRefreshLock('missing', 'owner')).toBe(false)
  })

  it('coordinates twenty concurrent callers through shared independent clients', async () => {
    const store = new FakeStore(new FakeClock())
    const second = store.fork()
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        (index % 2 === 0 ? store : second).acquireRefreshLock(
          'lock:demo',
          `owner-${index}`,
          SERVICE_LIMITS.lockLeaseMs,
        ),
      ),
    )
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await second.releaseRefreshLock('lock:demo', 'not-owner')).toBe(
      false,
    )
    expect(await store.releaseRefreshLock('lock:demo', 'owner-0')).toBe(true)
    expect(
      await second.acquireRefreshLock('lock:demo', 'new-owner', 8000),
    ).toBe(true)
  })

  it("expires a crashed owner's lease exactly at its deadline", async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    await store.acquireRefreshLock('lock', 'crashed', 8000)
    clock.advance(7999)
    expect(await store.acquireRefreshLock('lock', 'next', 8000)).toBe(false)
    clock.advance(1)
    expect(await store.acquireRefreshLock('lock', 'next', 8000)).toBe(true)
  })

  it("prevents a lost owner from publishing over or releasing a newer owner's work", async () => {
    const clock = new FakeClock()
    const first = new FakeStore(clock)
    const second = first.fork()
    const old = snapshot(clock)
    await first.acquireRefreshLock('lock', 'old-owner', 8000)
    clock.advance(8000)
    await second.acquireRefreshLock('lock', 'new-owner', 8000)
    const current = snapshot(clock)
    expect(
      await second.publishSnapshotIfOwner(
        'lock',
        'new-owner',
        'snapshot',
        current,
      ),
    ).toBe(true)
    expect(
      await first.publishSnapshotIfOwner('lock', 'old-owner', 'snapshot', old),
    ).toBe(false)
    expect(await first.releaseRefreshLock('lock', 'old-owner')).toBe(false)
    expect(await first.getSnapshot('snapshot')).toEqual(current)
    expect(await second.releaseRefreshLock('lock', 'new-owner')).toBe(true)
  })

  it('copies data on both publish and read, as serialised storage would', async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    const original = snapshot(clock)
    await store.acquireRefreshLock('lock', 'owner', 8000)
    await store.publishSnapshotIfOwner('lock', 'owner', 'snapshot', original)
    original.user = 'changed-after-publish'
    const firstRead = await store.getSnapshot('snapshot')
    expect(firstRead?.user).toBe('demo')
    Object.assign(firstRead ?? {}, { user: 'changed-after-read' })
    expect((await store.getSnapshot('snapshot'))?.user).toBe('demo')
  })

  it('retains stale data until, but not at, the retention deadline', async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    const data = snapshot(clock)
    await store.acquireRefreshLock('lock', 'owner', 8000)
    await store.publishSnapshotIfOwner('lock', 'owner', 'snapshot', data)
    clock.advance(30_000)
    expect(await store.getSnapshot('snapshot')).toEqual(data)
    clock.advance(269_999)
    expect(await store.getSnapshot('snapshot')).toEqual(data)
    clock.advance(1)
    expect(await store.getSnapshot('snapshot')).toBeNull()
  })

  it('can explicitly discard retained data without affecting another key', async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    await store.acquireRefreshLock('lock', 'owner', 8000)
    await store.publishSnapshotIfOwner('lock', 'owner', 'one', snapshot(clock))
    await store.publishSnapshotIfOwner('lock', 'owner', 'two', snapshot(clock))
    await store.deleteSnapshot('one')
    expect(await store.getSnapshot('one')).toBeNull()
    expect(await store.getSnapshot('two')).not.toBeNull()
  })

  it('only lets the current owner discard its specified snapshot', async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    const second = store.fork()
    await store.acquireRefreshLock('lock', 'owner', 8000)
    await store.publishSnapshotIfOwner('lock', 'owner', 'one', snapshot(clock))
    await store.publishSnapshotIfOwner('lock', 'owner', 'two', snapshot(clock))
    expect(await second.deleteSnapshotIfOwner('lock', 'not-owner', 'one')).toBe(
      false,
    )
    expect(await store.getSnapshot('one')).not.toBeNull()
    expect(await second.deleteSnapshotIfOwner('lock', 'owner', 'one')).toBe(
      true,
    )
    expect(await store.getSnapshot('one')).toBeNull()
    expect(await store.getSnapshot('two')).not.toBeNull()
    clock.advance(8000)
    expect(await store.deleteSnapshotIfOwner('lock', 'owner', 'two')).toBe(
      false,
    )
    expect(await store.getSnapshot('two')).not.toBeNull()
  })

  it('honours an aborted snapshot read without removing stored data', async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    await store.acquireRefreshLock('lock', 'owner', 8000)
    await store.publishSnapshotIfOwner(
      'lock',
      'owner',
      'snapshot',
      snapshot(clock),
    )
    const controller = new AbortController()
    controller.abort()
    await expect(
      store.getSnapshot('snapshot', controller.signal),
    ).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(await store.getSnapshot('snapshot')).not.toBeNull()
  })

  it('refuses non-cacheable, expired or malformed-expiry snapshots', async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    await store.acquireRefreshLock('lock', 'owner', 8000)
    for (const invalid of [
      { ...snapshot(clock), cacheable: false },
      { ...snapshot(clock), expiresAt: FIXED_TIME },
      { ...snapshot(clock), expiresAt: 'not-a-date' },
    ]) {
      await expect(
        store.publishSnapshotIfOwner('lock', 'owner', 'snapshot', invalid),
      ).rejects.toThrow(TypeError)
      expect(await store.getSnapshot('snapshot')).toBeNull()
    }
  })

  it('rejects invalid leases and empty ownership tokens', async () => {
    const store = new FakeStore(new FakeClock())
    for (const duration of [0, -1, 0.5, Infinity]) {
      await expect(
        store.acquireRefreshLock('lock', 'owner', duration),
      ).rejects.toThrow(RangeError)
    }
    await expect(store.acquireRefreshLock('lock', '', 8000)).rejects.toThrow(
      TypeError,
    )
  })
})

describe('FakeStore rolling windows', () => {
  it.each([60, 120])(
    'admits exactly %i simultaneous reservations across two clients',
    async (limit) => {
      const clock = new FakeClock()
      const store = new FakeStore(clock)
      const second = store.fork()
      const results = await Promise.all(
        Array.from({ length: limit + 1 }, (_, index) =>
          (index % 2 === 0 ? store : second).consumeWindow(
            'budget',
            `request-${index}`,
            limit,
            60_000,
            120_000,
          ),
        ),
      )
      expect(results.filter((result) => result.allowed)).toHaveLength(limit)
      expect(results[limit]).toEqual({
        allowed: false,
        retryAt: clock.now() + 60_000,
      })
      clock.advance(60_000)
      expect(
        await second.consumeWindow(
          'budget',
          'next-window',
          limit,
          60_000,
          120_000,
        ),
      ).toEqual({
        allowed: true,
        retryAt: null,
      })
    },
  )

  it('uses rolling expiry rather than resetting every entry at a fixed boundary', async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    const start = clock.now()
    await store.consumeWindow('budget', 'first', 2, 60_000, 120_000)
    clock.advance(1000)
    await store.consumeWindow('budget', 'second', 2, 60_000, 120_000)
    clock.advance(58_999)
    expect(
      await store.consumeWindow('budget', 'denied', 2, 60_000, 120_000),
    ).toEqual({
      allowed: false,
      retryAt: start + 60_000,
    })
    clock.advance(1)
    expect(
      (await store.consumeWindow('budget', 'third', 2, 60_000, 120_000))
        .allowed,
    ).toBe(true)
    expect(
      await store.consumeWindow('budget', 'still-full', 2, 60_000, 120_000),
    ).toEqual({
      allowed: false,
      retryAt: start + 61_000,
    })
  })

  it('does not refund an admitted attempt when subsequent provider work fails', async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    expect(
      (
        await store.consumeWindow(
          'budget',
          'failed-attempt',
          1,
          60_000,
          120_000,
        )
      ).allowed,
    ).toBe(true)
    expect(
      (await store.consumeWindow('budget', 'next-attempt', 1, 60_000, 120_000))
        .allowed,
    ).toBe(false)
    expect(
      (
        await store.consumeWindow(
          'other-budget',
          'next-attempt',
          1,
          60_000,
          120_000,
        )
      ).allowed,
    ).toBe(true)
  })

  it('rejects reused request IDs and invalid budget settings', async () => {
    const store = new FakeStore(new FakeClock())
    await store.consumeWindow('budget', 'same', 60, 60_000, 120_000)
    await expect(
      store.consumeWindow('budget', 'same', 60, 60_000, 120_000),
    ).rejects.toThrow('must not be reused')
    await expect(
      store.consumeWindow('budget', '', 60, 60_000, 120_000),
    ).rejects.toThrow(RangeError)
    await expect(
      store.consumeWindow('budget', 'new', 0, 60_000, 120_000),
    ).rejects.toThrow(RangeError)
    await expect(
      store.consumeWindow('budget', 'new', 60, 0, 120_000),
    ).rejects.toThrow(RangeError)
    await expect(
      store.consumeWindow('budget', 'new', 60, 60_000, 59_999),
    ).rejects.toThrow(RangeError)
    await expect(
      store.consumeWindow('budget', 'new', 60, 60_000, 120_000, {
        lock: { key: 'lock', token: '' },
      }),
    ).rejects.toThrow(RangeError)
  })

  it('does not spend budget unless the caller still owns its lease', async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    const second = store.fork()
    await store.acquireRefreshLock('lock', 'old-owner', 8000)
    clock.advance(8000)
    await second.acquireRefreshLock('lock', 'new-owner', 8000)
    await expect(
      store.consumeWindow('budget', 'lost', 1, 60_000, 120_000, {
        lock: { key: 'lock', token: 'old-owner' },
      }),
    ).rejects.toMatchObject({ kind: 'refresh_busy' })
    expect(
      await second.consumeWindow('budget', 'current', 1, 60_000, 120_000, {
        lock: { key: 'lock', token: 'new-owner' },
      }),
    ).toEqual({ allowed: true, retryAt: null })
    expect(
      (await store.consumeWindow('budget', 'full', 1, 60_000, 120_000)).allowed,
    ).toBe(false)
  })

  it('checks the longest shared cooldown atomically without spending budget on a refusal', async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    const second = store.fork()
    const guard = { cooldownKeys: ['global', 'user'] }
    await store.setCooldown('global', clock.now() + 60_000)
    await second.setCooldown('user', clock.now() + 90_000)
    expect(
      await store.consumeWindow('budget', 'denied', 1, 60_000, 120_000, guard),
    ).toEqual({
      allowed: false,
      retryAt: clock.now() + 90_000,
    })
    clock.advance(90_000)
    expect(
      await second.consumeWindow(
        'budget',
        'admitted',
        1,
        60_000,
        120_000,
        guard,
      ),
    ).toEqual({
      allowed: true,
      retryAt: null,
    })
    expect(
      (await store.consumeWindow('budget', 'full', 1, 60_000, 120_000, guard))
        .allowed,
    ).toBe(false)
  })
})

describe('FakeStore cooldowns', () => {
  it('shares and extends a cooldown without shortening it', async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    const second = store.fork()
    const start = clock.now()
    await store.setCooldown('upstream', start + 60_000)
    await second.setCooldown('upstream', start + 10_000)
    expect(await second.getCooldown('upstream')).toBe(start + 60_000)
    await second.setCooldown('upstream', start + 90_000)
    clock.advance(89_999)
    expect(await store.getCooldown('upstream')).toBe(start + 90_000)
    clock.advance(1)
    expect(await store.getCooldown('upstream')).toBeNull()
  })

  it('keeps per-user cooldowns isolated and rejects non-future deadlines', async () => {
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    await store.setCooldown('user:one', clock.now() + 10_000)
    expect(await store.getCooldown('user:two')).toBeNull()
    await expect(store.setCooldown('user:one', clock.now())).rejects.toThrow(
      RangeError,
    )
    await expect(store.setCooldown('user:one', NaN)).rejects.toThrow(RangeError)
  })
})
