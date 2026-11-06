import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { checkClientLimit } from '../../src/service/client-limit.js'
import { FakeClock } from '../helpers/fake-clock.js'
import { FakeStore } from '../helpers/fake-store.js'
import { serviceConfig } from '../helpers/service-fixture.js'

function context(isVercel = false) {
  const clock = new FakeClock()
  const store = new FakeStore(clock)
  const report = vi.fn()
  return { clock, store, report, config: serviceConfig(), isVercel }
}

describe('trusted client limits', () => {
  it('hashes the client address and never stores/logs a raw IP or salt', async () => {
    const options = context()
    const consume = vi.spyOn(options.store, 'consumeWindow')
    const address = '192.0.2.10'
    await checkClientLimit({ remoteAddress: address }, options)
    const expected = createHmac('sha256', options.config.rateLimitSalt)
      .update(address)
      .digest('hex')
    expect(consume.mock.calls[0]?.[0]).toBe(
      `${options.config.cacheNamespace}:client:v1:${expected}`,
    )
    expect(consume.mock.calls[0]?.slice(2)).toEqual([120, 60_000, 120_000])
    expect(JSON.stringify(consume.mock.calls)).not.toContain(address)
    expect(JSON.stringify(options.report.mock.calls)).not.toContain(address)
    expect(JSON.stringify(consume.mock.calls)).not.toContain(
      options.config.rateLimitSalt,
    )
  })

  it('ignores spoofed forwarded headers locally and shares limits between clients', async () => {
    const options = context()
    const other = { ...options, store: options.store.fork() }
    for (let index = 0; index < 120; index++) {
      await checkClientLimit(
        {
          remoteAddress: '192.0.2.10',
          forwardedFor: `198.51.100.${index}`,
        },
        index % 2 ? other : options,
      )
    }
    await expect(
      checkClientLimit(
        {
          remoteAddress: '192.0.2.10',
          forwardedFor: '203.0.113.20',
        },
        other,
      ),
    ).rejects.toMatchObject({
      kind: 'client_limit',
      status: 429,
      retryAfterSeconds: 60,
    })
    options.clock.advance(60_000)
    await expect(
      checkClientLimit({ remoteAddress: '192.0.2.10' }, other),
    ).resolves.toBeUndefined()
  })

  it('uses only the provider-supplied single IP in Vercel context', async () => {
    const options = context(true)
    const consume = vi.spyOn(options.store, 'consumeWindow')
    await checkClientLimit(
      {
        remoteAddress: '192.0.2.10',
        forwardedFor: '198.51.100.20',
      },
      options,
    )
    const expected = createHmac('sha256', options.config.rateLimitSalt)
      .update('198.51.100.20')
      .digest('hex')
    expect(consume.mock.calls[0]?.[0]).toContain(expected)
  })

  it('puts missing, invalid and multi-valued Vercel identities in one unknown bucket', async () => {
    const options = context(true)
    const identities = [
      {},
      { forwardedFor: 'invalid' },
      { forwardedFor: '192.0.2.1, 192.0.2.2' },
      { forwardedFor: ['192.0.2.1', '192.0.2.2'] },
      { forwardedFor: '192.0.2.1:80' },
      { forwardedFor: 'fe80::1%eth0' },
    ]
    for (let index = 0; index < 120; index++) {
      await checkClientLimit(
        identities[index % identities.length] ?? {},
        options,
      )
    }
    await expect(
      checkClientLimit({ remoteAddress: '203.0.113.10' }, options),
    ).rejects.toMatchObject({ kind: 'client_limit' })
    expect(options.report).toHaveBeenCalledWith({
      event: 'CLIENT_IDENTITY_UNKNOWN',
    })
  })

  it.each([
    ['2001:0DB8:0:0:0:0:0:1', '2001:db8::1'],
    ['::ffff:c000:20a', '192.0.2.10'],
    ['::ffff:192.0.2.10', '192.0.2.10'],
  ])('canonicalises equivalent addresses %s and %s', async (first, second) => {
    const options = context()
    const consume = vi.spyOn(options.store, 'consumeWindow')
    await checkClientLimit({ remoteAddress: first }, options)
    await checkClientLimit({ remoteAddress: second }, options)
    expect(consume.mock.calls[0]?.[0]).toBe(consume.mock.calls[1]?.[0])
  })

  it('fails closed and redacts unexpected storage errors', async () => {
    const options = context()
    vi.spyOn(options.store, 'consumeWindow').mockRejectedValue(
      new Error('private-client-detail'),
    )
    await expect(
      checkClientLimit({ remoteAddress: '192.0.2.10' }, options),
    ).rejects.toMatchObject({
      kind: 'storage',
      status: 503,
    })
    expect(JSON.stringify(options.report.mock.calls)).not.toContain(
      'private-client-detail',
    )
    expect(fetch).not.toHaveBeenCalled()
  })
})
