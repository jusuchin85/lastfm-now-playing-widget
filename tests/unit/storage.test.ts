import { afterEach, describe, expect, it, vi } from 'vitest'
import { SERVICE_LIMITS } from '../../src/config.js'
import { createRedisStore } from '../../src/storage/redis.js'
import { redisScripts } from '../../src/storage/scripts.js'
import { FakeClock } from '../helpers/fake-clock.js'
import { serviceConfig, syntheticSnapshot } from '../helpers/service-fixture.js'

afterEach(() => vi.useRealTimers())

function context(result: unknown = null) {
  const transport = vi.mocked(fetch)
  transport.mockImplementation(async () => Response.json({ result }))
  const clock = new FakeClock()
  const report = vi.fn()
  const store = createRedisStore(serviceConfig(), { clock, report })
  function command(index = 0): unknown[] {
    const body = transport.mock.calls[index]?.[1]?.body
    if (typeof body !== 'string')
      throw new Error('Expected a serialised Redis command.')
    const parsed: unknown = JSON.parse(body)
    if (!Array.isArray(parsed))
      throw new Error('Expected a Redis command array.')
    return parsed
  }
  return { transport, clock, report, store, command }
}

describe('pinned Redis transport', () => {
  it('performs one request per operation with no automatic pipelining or caching', async () => {
    const { store, command, transport } = context()
    expect(await store.getSnapshot('snapshot')).toBeNull()
    expect(command()).toEqual(['get', 'snapshot'])
    expect(transport).toHaveBeenCalledExactlyOnceWith(
      'https://redis.example',
      expect.objectContaining({
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        signal: expect.any(AbortSignal),
      }),
    )
    const headers = new Headers(transport.mock.calls[0]?.[1]?.headers)
    expect(headers.has('Upstash-Telemetry-Sdk')).toBe(false)
    expect(headers.has('Upstash-Encoding')).toBe(false)
  })

  it('does not replay a failed non-idempotent command', async () => {
    const { store, transport, report } = context()
    transport.mockRejectedValue(new Error('private-command-and-credentials'))
    await expect(
      store.acquireRefreshLock('lock', 'owner', 8000),
    ).rejects.toMatchObject({
      kind: 'storage',
      code: 'SERVICE_UNAVAILABLE',
      status: 503,
    })
    expect(transport).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(report.mock.calls)).not.toContain('private')
  })

  it("does not expose the SDK's upstream command/error content", async () => {
    const { store, transport, report } = context()
    transport.mockResolvedValueOnce(
      Response.json({ error: 'private-command-content' }, { status: 503 }),
    )
    await expect(store.getSnapshot('snapshot')).rejects.toMatchObject({
      message: 'Shared storage is unavailable.',
    })
    expect(transport).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(report.mock.calls)).not.toContain(
      'private-command-content',
    )
  })

  it.each(['fetch', 'body'] as const)(
    'bounds a stalled Redis %s at 1000 ms',
    async (stage) => {
      vi.useFakeTimers()
      const { store, transport, report } = context()
      if (stage === 'fetch') {
        transport.mockImplementation(() => new Promise(() => {}))
      } else {
        transport.mockResolvedValue(
          new Response(new ReadableStream({ start() {} })),
        )
      }
      const result = store.acquireRefreshLock('lock', 'owner', 8000)
      const assertion = expect(result).rejects.toMatchObject({
        kind: 'storage',
      })
      await vi.advanceTimersByTimeAsync(1000)
      await assertion
      expect(transport).toHaveBeenCalledTimes(1)
      expect(transport.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
      expect(report).toHaveBeenCalledExactlyOnceWith({
        event: 'STORAGE_FAILED',
      })
    },
  )

  it('fails closed on a redirect or an error envelope without forwarding the command', async () => {
    const { store, transport, report } = context()
    for (const response of [
      Response.json(
        { result: null },
        {
          status: 307,
          headers: { Location: 'https://unapproved.example' },
        },
      ),
      Response.json({ result: null, error: 'private-command-detail' }),
      Response.json({}),
    ]) {
      transport.mockResolvedValueOnce(response)
      await expect(store.getSnapshot('snapshot')).rejects.toMatchObject({
        kind: 'storage',
      })
    }
    expect(transport).toHaveBeenCalledTimes(3)
    expect(report).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(report.mock.calls)).not.toContain(
      'private-command-detail',
    )
  })

  it('treats cancellation as a failed write, with no retry or successful abort result', async () => {
    vi.useFakeTimers()
    const { store, transport } = context()
    transport.mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal?.reason),
          )
        }),
    )
    const result = store.acquireRefreshLock('lock', 'owner', 8000)
    const assertion = expect(result).rejects.toMatchObject({ kind: 'storage' })
    await vi.advanceTimersByTimeAsync(1000)
    await assertion
    expect(transport).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not issue a request with an already-cancelled parent signal', async () => {
    const { store, transport } = context()
    const parent = new AbortController()
    parent.abort(new Error('private-parent-abort'))
    await expect(
      store.getSnapshot('snapshot', parent.signal),
    ).rejects.toMatchObject({
      kind: 'storage',
      message: 'Shared storage is unavailable.',
    })
    expect(transport).not.toHaveBeenCalled()
  })

  it("creates a new signal while retaining the SDK's read-your-writes token", async () => {
    const { store, transport } = context()
    transport.mockResolvedValueOnce(
      Response.json(
        { result: null },
        {
          headers: { 'upstash-sync-token': 'synthetic-sync-token' },
        },
      ),
    )
    await store.getSnapshot('first')
    await store.getSnapshot('second')
    expect(transport.mock.calls[0]?.[1]?.signal).not.toBe(
      transport.mock.calls[1]?.[1]?.signal,
    )
    expect(
      new Headers(transport.mock.calls[1]?.[1]?.headers).get(
        'upstash-sync-token',
      ),
    ).toBe('synthetic-sync-token')
  })
})

describe('snapshot/ownership command contracts', () => {
  it('acquires an expiring lock with SET NX PX', async () => {
    const { store, command } = context('OK')
    expect(await store.acquireRefreshLock('lock', 'owner', 8000)).toBe(true)
    expect(command()).toEqual(['set', 'lock', 'owner', 'nx', 'px', 8000])
  })

  it('interprets a contended lock as a miss, not a transport failure', async () => {
    expect(
      await context().store.acquireRefreshLock('lock', 'owner', 8000),
    ).toBe(false)
  })

  it('passes the owner, snapshot and absolute expiry to one atomic publication', async () => {
    const { store, command, clock } = context(1)
    const snapshot = syntheticSnapshot(clock)
    expect(
      await store.publishSnapshotIfOwner('lock', 'owner', 'snapshot', snapshot),
    ).toBe(true)
    expect(command()).toEqual([
      'eval',
      redisScripts.publish,
      2,
      'lock',
      'snapshot',
      'owner',
      expect.any(String),
      Date.parse(snapshot.expiresAt),
    ])
    const serialised = command()[6]
    if (typeof serialised !== 'string')
      throw new Error('Expected a serialised snapshot.')
    expect(JSON.parse(serialised)).toEqual(snapshot)
    expect(redisScripts.publish).toContain(
      'redis.call("GET", KEYS[1]) ~= ARGV[1]',
    )
    expect(redisScripts.publish).toContain(
      'redis.call("PEXPIREAT", KEYS[2], ARGV[3])',
    )
  })

  it('stores only validated model fields rather than incidental provider properties', async () => {
    const { store, command, clock } = context(1)
    const snapshot = syntheticSnapshot(clock)
    const withExtraFields = {
      ...snapshot,
      nowPlaying: {
        ...snapshot.nowPlaying,
        title: 'Synthetic',
        artist: 'Fixture',
        album: '',
        url: null,
        extra: 'unexpected-field',
      },
    }
    await store.publishSnapshotIfOwner(
      'lock',
      'owner',
      'snapshot',
      withExtraFields,
    )
    expect(JSON.stringify(command())).not.toContain('unexpected-field')
  })

  it('checks ownership for both release and terminal/no-store invalidation', async () => {
    const { store, command } = context(0)
    expect(await store.releaseRefreshLock('lock', 'lost-owner')).toBe(false)
    expect(command()).toEqual([
      'eval',
      redisScripts.release,
      1,
      'lock',
      'lost-owner',
    ])
    expect(
      await store.deleteSnapshotIfOwner('lock', 'lost-owner', 'snapshot'),
    ).toBe(false)
    expect(command(1)).toEqual([
      'eval',
      redisScripts.discard,
      2,
      'lock',
      'snapshot',
      'lost-owner',
    ])
  })

  it('validates and parses a bounded snapshot without trusting SDK deserialisation', async () => {
    const snapshot = syntheticSnapshot()
    const { store, clock } = context(JSON.stringify(snapshot))
    expect(await store.getSnapshot('snapshot')).toEqual(snapshot)
    clock.advance(SERVICE_LIMITS.retentionMs)
    expect(await store.getSnapshot('snapshot')).toBeNull()
  })

  it.each([{}, 42, 'not-json', '{}', 'x'.repeat(32769)])(
    'fails closed on corrupt or oversized snapshot storage (%#)',
    async (value) => {
      await expect(
        context(value).store.getSnapshot('snapshot'),
      ).rejects.toMatchObject({
        kind: 'storage',
      })
    },
  )

  it('reports invalid command replies without exposing their contents', async () => {
    const { store, report } = context('private-unexpected-result')
    for (const operation of [
      () => store.acquireRefreshLock('lock', 'owner', 8000),
      () => store.releaseRefreshLock('lock', 'owner'),
      () => store.deleteSnapshotIfOwner('lock', 'owner', 'snapshot'),
      () => store.getCooldown('cooldown'),
      () =>
        store.setCooldown('cooldown', Date.parse('2026-10-01T00:01:00.000Z')),
    ]) {
      await expect(operation()).rejects.toMatchObject({ kind: 'storage' })
    }
    expect(report.mock.calls).toEqual(
      Array.from({ length: 5 }, () => [{ event: 'STORAGE_FAILED' }]),
    )
  })

  it('refuses non-cacheable or oversized data before issuing a write', async () => {
    const { store, transport } = context()
    const snapshot = syntheticSnapshot()
    await expect(
      store.publishSnapshotIfOwner('lock', 'owner', 'snapshot', {
        ...snapshot,
        cacheable: false,
      }),
    ).rejects.toMatchObject({ kind: 'storage' })
    await expect(
      store.publishSnapshotIfOwner('lock', 'owner', 'snapshot', {
        ...snapshot,
        nowPlaying: {
          title: 'x'.repeat(32769),
          artist: 'synthetic',
          album: '',
          url: null,
        },
      }),
    ).rejects.toMatchObject({ kind: 'storage' })
    expect(transport).not.toHaveBeenCalled()
  })
})

describe('atomic budgets and cooldowns', () => {
  it('checks ownership, both cooldowns and the rolling budget in the same Lua call', async () => {
    const { store, command } = context([1, 0])
    expect(
      await store.consumeWindow('budget', 'attempt', 60, 60_000, 120_000, {
        lock: { key: 'lock', token: 'owner' },
        cooldownKeys: ['global-cooldown', 'user-cooldown'],
      }),
    ).toEqual({ allowed: true, retryAt: null })
    expect(command()).toEqual([
      'eval',
      redisScripts.consumeWindow,
      4,
      'budget',
      'lock',
      'global-cooldown',
      'user-cooldown',
      60,
      60_000,
      120_000,
      'attempt',
      'owner',
    ])
    for (const operation of [
      'TIME',
      'ZREMRANGEBYSCORE',
      'ZCARD',
      'ZADD',
      'PEXPIRE',
      'PTTL',
    ]) {
      expect(redisScripts.consumeWindow).toContain(`"${operation}"`)
    }
  })

  it("returns the server-calculated delay in the caller's clock domain", async () => {
    const { store, clock } = context([0, 12_345])
    expect(
      await store.consumeWindow('budget', 'attempt', 60, 60_000, 120_000),
    ).toEqual({
      allowed: false,
      retryAt: clock.now() + 12_345,
    })
  })

  it('rejects a reservation if its refresh lease has been lost', async () => {
    await expect(
      context([-1, 0]).store.consumeWindow(
        'budget',
        'attempt',
        60,
        60_000,
        120_000,
      ),
    ).rejects.toMatchObject({ kind: 'refresh_busy' })
  })

  it.each([
    null,
    [],
    [1],
    [0, -1],
    [0, 0],
    [0, '1000'],
    [2, 0],
    [1, 1],
    [-1, null],
  ])('rejects malformed admission replies (%#)', async (value) => {
    const { store, report } = context(value)
    await expect(
      store.consumeWindow('budget', 'attempt', 60, 60_000, 120_000),
    ).rejects.toMatchObject({ kind: 'storage' })
    expect(report).toHaveBeenCalledExactlyOnceWith({ event: 'STORAGE_FAILED' })
  })

  it('cannot disable ownership verification with an empty guard token', async () => {
    const { store, transport } = context([1, 0])
    await expect(
      store.consumeWindow('budget', 'attempt', 60, 60_000, 120_000, {
        lock: { key: 'lock', token: '' },
      }),
    ).rejects.toMatchObject({ kind: 'storage' })
    expect(transport).not.toHaveBeenCalled()
  })

  it('sets relative cooldown TTLs and never shortens an existing cooldown in Lua', async () => {
    const { store, clock, command } = context(1)
    await store.setCooldown('cooldown', clock.now() + 60_000)
    expect(command()).toEqual([
      'eval',
      redisScripts.setCooldown,
      1,
      'cooldown',
      60_000,
    ])
    expect(redisScripts.setCooldown).toContain(
      'math.max(current, tonumber(ARGV[1]))',
    )
    expect(redisScripts.setCooldown).toContain('"PX", duration')
  })

  it('reads remaining cooldown time without renewing it', async () => {
    const { store, clock, command } = context(10_000)
    expect(await store.getCooldown('cooldown')).toBe(clock.now() + 10_000)
    expect(command()).toEqual(['eval', redisScripts.getCooldown, 1, 'cooldown'])
    expect(await context(0).store.getCooldown('missing')).toBeNull()
  })
})
