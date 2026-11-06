import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { normaliseRecentTracks } from '../../src/lastfm/normalise.js'
import { getWidgetData } from '../../src/service/recent.js'
import { type Clock, systemClock } from '../../src/service/runtime.js'
import { getLastfmFixture } from '../fixtures/lastfm.js'
import { serviceConfig } from '../helpers/service-fixture.js'
import { createRedisTestHarness, type RedisTestHarness } from './harness.js'

describe('real Redis Lua lock and snapshot coordination (TEST-008, TEST-017)', () => {
  let clock: Clock
  let harness: RedisTestHarness

  beforeEach(() => {
    clock = systemClock
    harness = createRedisTestHarness(clock)
  })

  afterEach(async () => {
    await harness?.cleanup()
  })

  it('enforces exclusive lock acquisition, positive TTLs, and token-checked publish/delete/release across two clients', async () => {
    const lockKey = harness.key('lock:demo')
    const snapshotKey = harness.key('snap:demo')
    const snapshotA = normaliseRecentTracks(
      getLastfmFixture('playing'),
      'demo',
      clock.now(),
    )
    const snapshotB = normaliseRecentTracks(
      getLastfmFixture('idle'),
      'demo',
      clock.now(),
    )

    expect(
      await harness.storeA.acquireRefreshLock(lockKey, 'token-a', 8_000),
    ).toBe(true)
    expect(
      await harness.storeB.acquireRefreshLock(lockKey, 'token-b', 8_000),
    ).toBe(false)
    expect(await harness.pttl(lockKey)).toBeGreaterThan(0)

    expect(
      await harness.storeB.publishSnapshotIfOwner(
        lockKey,
        'token-b',
        snapshotKey,
        snapshotB,
      ),
    ).toBe(false)
    expect(
      await harness.storeB.deleteSnapshotIfOwner(
        lockKey,
        'token-b',
        snapshotKey,
      ),
    ).toBe(false)
    expect(await harness.storeB.releaseRefreshLock(lockKey, 'token-b')).toBe(
      false,
    )

    await expect(
      harness.storeA.publishSnapshotIfOwner(lockKey, 'token-a', snapshotKey, {
        ...snapshotA,
        cacheable: false,
      }),
    ).rejects.toMatchObject({ kind: 'storage' })

    expect(
      await harness.storeA.publishSnapshotIfOwner(
        lockKey,
        'token-a',
        snapshotKey,
        snapshotA,
      ),
    ).toBe(true)
    expect(await harness.pttl(snapshotKey)).toBeGreaterThan(0)
    expect(await harness.storeB.getSnapshot(snapshotKey)).toEqual(snapshotA)

    expect(
      await harness.storeA.deleteSnapshotIfOwner(
        lockKey,
        'token-a',
        snapshotKey,
      ),
    ).toBe(true)
    expect(await harness.storeB.getSnapshot(snapshotKey)).toBeNull()

    expect(await harness.storeA.releaseRefreshLock(lockKey, 'token-a')).toBe(
      true,
    )
    expect(
      await harness.storeB.acquireRefreshLock(lockKey, 'token-b', 8_000),
    ).toBe(true)
    expect(await harness.storeB.releaseRefreshLock(lockKey, 'token-b')).toBe(
      true,
    )
  })

  it('prevents a former lock owner from overwriting or deleting after lease expiry', async () => {
    const lockKey = harness.key('lock:expiry')
    const snapshotKey = harness.key('snap:expiry')
    const staleOwnerSnapshot = normaliseRecentTracks(
      getLastfmFixture('playing'),
      'demo',
      clock.now(),
    )
    const currentOwnerSnapshot = normaliseRecentTracks(
      getLastfmFixture('idle'),
      'demo',
      clock.now(),
    )

    expect(
      await harness.storeA.acquireRefreshLock(lockKey, 'expired-owner', 150),
    ).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 250))

    expect(
      await harness.storeB.acquireRefreshLock(lockKey, 'new-owner', 8_000),
    ).toBe(true)
    expect(
      await harness.storeB.publishSnapshotIfOwner(
        lockKey,
        'new-owner',
        snapshotKey,
        currentOwnerSnapshot,
      ),
    ).toBe(true)

    expect(
      await harness.storeA.publishSnapshotIfOwner(
        lockKey,
        'expired-owner',
        snapshotKey,
        staleOwnerSnapshot,
      ),
    ).toBe(false)
    expect(
      await harness.storeA.deleteSnapshotIfOwner(
        lockKey,
        'expired-owner',
        snapshotKey,
      ),
    ).toBe(false)
    expect(
      await harness.storeA.releaseRefreshLock(lockKey, 'expired-owner'),
    ).toBe(false)
    expect(await harness.storeB.getSnapshot(snapshotKey)).toEqual(
      currentOwnerSnapshot,
    )
  })

  it('coordinates two independent service instances so a concurrent cold miss performs one fetch', async () => {
    const config = serviceConfig({
      lastfmApiKey: `redis-coord-${randomUUID()}`,
    })
    const username = `u_${randomUUID().replace(/-/gu, '').slice(0, 12)}`
    const request = {
      url: `/widget.svg?user=${username}&count=2`,
      kind: 'widget' as const,
      client: { remoteAddress: '127.0.0.1' },
    }
    let providerCalls = 0

    const provider = async (user: string) => {
      providerCalls += 1
      await new Promise((resolve) => setTimeout(resolve, 120))
      return normaliseRecentTracks(
        getLastfmFixture('playing'),
        user,
        clock.now(),
      )
    }

    const [first, second] = await Promise.all([
      getWidgetData(request, {
        config,
        store: harness.storeA,
        clock,
        provider,
      }),
      getWidgetData(request, {
        config,
        store: harness.storeB,
        clock,
        provider,
      }),
    ])

    expect(providerCalls).toBe(1)
    expect(first.data.state).toBe('playing')
    expect(second.data.state).toBe('playing')
    expect(first.data.recentTracks).toHaveLength(2)
    expect(second.data.recentTracks).toHaveLength(2)
  })
})
