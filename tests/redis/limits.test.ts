import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkClientLimit } from '../../src/service/client-limit.js'
import { type Clock, systemClock } from '../../src/service/runtime.js'
import { serviceConfig } from '../helpers/service-fixture.js'
import { createRedisTestHarness, type RedisTestHarness } from './harness.js'

describe('real Redis Lua sliding-window rate limits and cooldowns (TEST-009, TEST-017)', () => {
  let clock: Clock
  let harness: RedisTestHarness

  beforeEach(() => {
    clock = systemClock
    harness = createRedisTestHarness(clock)
  })

  afterEach(async () => {
    await harness?.cleanup()
  })

  it('enforces the 60-attempt upstream window and lock/cooldown guards across two Redis clients', async () => {
    const budgetKey = harness.key('budget:upstream')
    const expiryKey = harness.key('budget:expiry')
    const lockKey = harness.key('lock:upstream')
    const cooldownKey = harness.key('cooldown:upstream')

    expect(
      await harness.storeA.acquireRefreshLock(lockKey, 'owner-token', 15_000),
    ).toBe(true)

    await expect(
      harness.storeB.consumeWindow(
        budgetKey,
        'wrong-owner-req',
        60,
        60_000,
        120_000,
        {
          lock: { key: lockKey, token: 'wrong-token' },
          cooldownKeys: [cooldownKey],
        },
      ),
    ).rejects.toMatchObject({
      kind: 'refresh_busy',
    })

    for (let index = 1; index <= 60; index += 1) {
      const client = index % 2 === 0 ? harness.storeA : harness.storeB
      const result = await client.consumeWindow(
        budgetKey,
        `req-${index}`,
        60,
        60_000,
        120_000,
        {
          lock: { key: lockKey, token: 'owner-token' },
          cooldownKeys: [cooldownKey],
        },
      )
      expect(result.allowed).toBe(true)
    }

    const overflow = await harness.storeB.consumeWindow(
      budgetKey,
      'req-61',
      60,
      60_000,
      120_000,
      {
        lock: { key: lockKey, token: 'owner-token' },
        cooldownKeys: [cooldownKey],
      },
    )
    expect(overflow.allowed).toBe(false)
    if (!overflow.allowed) {
      expect(overflow.retryAt).toBeGreaterThan(clock.now())
    }
    expect(await harness.pttl(budgetKey)).toBeGreaterThan(0)

    expect(
      (
        await harness.storeA.consumeWindow(
          expiryKey,
          'short-1',
          1,
          300,
          2_000,
          {
            lock: { key: lockKey, token: 'owner-token' },
            cooldownKeys: [cooldownKey],
          },
        )
      ).allowed,
    ).toBe(true)
    expect(
      (
        await harness.storeB.consumeWindow(
          expiryKey,
          'short-2',
          1,
          300,
          2_000,
          {
            lock: { key: lockKey, token: 'owner-token' },
            cooldownKeys: [cooldownKey],
          },
        )
      ).allowed,
    ).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 350))
    const afterWindow = await harness.storeA.consumeWindow(
      expiryKey,
      'short-after-window',
      1,
      300,
      2_000,
      {
        lock: { key: lockKey, token: 'owner-token' },
        cooldownKeys: [cooldownKey],
      },
    )
    expect(afterWindow.allowed).toBe(true)
  })

  it('enforces the 120-request client IP window and monotonic global cooldown across two clients', async () => {
    const config = serviceConfig({
      rateLimitSalt: `redis-rate-secret-${randomUUID()}-padding-bytes`,
    })
    const clientAddress = {
      forwardedFor: '203.0.113.42',
      remoteAddress: '127.0.0.1',
    }
    const otherClientAddress = {
      forwardedFor: '203.0.113.43',
      remoteAddress: '127.0.0.1',
    }

    for (let index = 1; index <= 120; index += 1) {
      const store = index % 2 === 0 ? harness.storeA : harness.storeB
      await expect(
        checkClientLimit(clientAddress, {
          config,
          store,
          isVercel: true,
          clock,
        }),
      ).resolves.toBeUndefined()
    }

    await expect(
      checkClientLimit(clientAddress, {
        config,
        store: harness.storeB,
        isVercel: true,
        clock,
      }),
    ).rejects.toMatchObject({
      kind: 'client_limit',
    })

    await expect(
      checkClientLimit(otherClientAddress, {
        config,
        store: harness.storeA,
        isVercel: true,
        clock,
      }),
    ).resolves.toBeUndefined()

    const cooldownKey = harness.key('cooldown:monotonic')
    await harness.storeA.setCooldown(cooldownKey, clock.now() + 45_000)
    await harness.storeB.setCooldown(cooldownKey, clock.now() + 10_000)
    const retryAt = await harness.storeB.getCooldown(cooldownKey)
    expect(retryAt).not.toBeNull()
    expect((retryAt ?? 0) - clock.now()).toBeGreaterThan(30_000)
  })
})
