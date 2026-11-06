import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import express from 'express'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configureApp } from '../../src/http/app.js'
import { normaliseRecentTracks } from '../../src/lastfm/normalise.js'
import { type Clock, systemClock } from '../../src/service/runtime.js'
import { WIDGET_LIMITS } from '../../src/shared/options.js'
import { getLastfmFixture } from '../fixtures/lastfm.js'
import { serviceConfig } from '../helpers/service-fixture.js'
import { createRedisTestHarness, type RedisTestHarness } from './harness.js'

async function startServer(
  app: express.Express,
): Promise<{ server: Server; origin: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        reject(new Error('Expected TCP address'))
        return
      }
      resolve({ server, origin: `http://127.0.0.1:${address.port}` })
    })
    server.on('error', reject)
  })
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

describe('multi-instance synthetic traffic suite backed by real Redis (TEST-020)', () => {
  let clock: Clock
  let harness: RedisTestHarness
  const servers: Server[] = []

  beforeEach(() => {
    clock = systemClock
    harness = createRedisTestHarness(clock)
  })

  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop()
      if (server !== undefined) {
        await closeServer(server)
      }
    }
    await harness?.cleanup()
  })

  it('coalesces 20 simultaneous cold requests across two HTTP instances into a single provider call and isolates users', async () => {
    const config = serviceConfig({
      lastfmApiKey: `traffic-coalesce-${randomUUID()}`,
      rateLimitSalt: `traffic-secret-${randomUUID()}-padding-bytes`,
    })
    const sharedUser = `u_${randomUUID().replace(/-/gu, '').slice(0, 10)}`
    const secondUser = `v_${randomUUID().replace(/-/gu, '').slice(0, 10)}`
    let sharedUserCalls = 0

    const provider = async (user: string) => {
      if (user === sharedUser) {
        sharedUserCalls += 1
        await new Promise((resolve) => setTimeout(resolve, 100))
        return normaliseRecentTracks(
          getLastfmFixture('playing'),
          user,
          clock.now(),
        )
      }
      return normaliseRecentTracks(getLastfmFixture('idle'), user, clock.now())
    }

    const instanceA = await startServer(
      configureApp(express(), {
        config,
        clock,
        store: harness.storeA,
        isVercel: true,
        report: () => {},
        provider,
      }),
    )
    const instanceB = await startServer(
      configureApp(express(), {
        config,
        clock,
        store: harness.storeB,
        isVercel: true,
        report: () => {},
        provider,
      }),
    )
    servers.push(instanceA.server, instanceB.server)

    const paths = [
      `/api/recent?user=${sharedUser}&count=2`,
      `/widget.svg?user=${sharedUser}&count=2&theme=dark&width=600`,
      `/widget.png?user=${sharedUser}&count=1&theme=light&width=320`,
      `/embed?user=${sharedUser}&count=2&theme=dark&width=600`,
    ]

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, index) => {
        const base = index % 2 === 0 ? instanceA.origin : instanceB.origin
        const path =
          paths[index % paths.length] ??
          `/api/recent?user=${sharedUser}&count=2`
        return fetch(`${base}${path}`, {
          headers: { 'x-vercel-forwarded-for': `198.51.100.${index + 1}` },
        })
      }),
    )

    expect(sharedUserCalls).toBe(1)
    for (const response of responses) {
      expect([200, 503]).toContain(response.status)
      if (response.status === 503) {
        expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0)
      }
    }
    expect(responses.filter((res) => res.status === 200).length).toBe(20)

    const isolatedResponse = await fetch(
      `${instanceB.origin}/api/recent?user=${secondUser}&count=1`,
      {
        headers: { 'x-vercel-forwarded-for': '198.51.100.250' },
      },
    )
    expect(isolatedResponse.status).toBe(200)
    const isolatedJson = (await isolatedResponse.json()) as {
      user: string
      state: string
    }
    expect(isolatedJson.user).toBe(secondUser)
    expect(isolatedJson.state).toBe('idle')
  })

  it('caps synthetic upstream attempts at 60 across 61 distinct users within 60 seconds and enforces render byte bounds', async () => {
    const config = serviceConfig({
      lastfmApiKey: `traffic-budget-${randomUUID()}`,
      rateLimitSalt: `traffic-rate-${randomUUID()}-padding-bytes`,
    })
    let upstreamAttempts = 0

    const provider = async (user: string) => {
      upstreamAttempts += 1
      return normaliseRecentTracks(
        getLastfmFixture('playing'),
        user,
        clock.now(),
      )
    }

    const instanceA = await startServer(
      configureApp(express(), {
        config,
        clock,
        store: harness.storeA,
        isVercel: true,
        report: () => {},
        provider,
      }),
    )
    const instanceB = await startServer(
      configureApp(express(), {
        config,
        clock,
        store: harness.storeB,
        isVercel: true,
        report: () => {},
        provider,
      }),
    )
    servers.push(instanceA.server, instanceB.server)

    const batchTag = randomUUID().replace(/-/gu, '').slice(0, 6)
    const statuses: number[] = []
    for (let index = 1; index <= 61; index += 1) {
      const origin = index % 2 === 0 ? instanceA.origin : instanceB.origin
      const response = await fetch(
        `${origin}/api/recent?user=u_${batchTag}_${index}&count=1`,
        {
          headers: { 'x-vercel-forwarded-for': `203.0.113.${index}` },
        },
      )
      statuses.push(response.status)
    }

    expect(upstreamAttempts).toBe(60)
    expect(statuses.filter((status) => status === 200)).toHaveLength(60)
    expect(statuses[60]).toBe(503)

    const oversizedSvgServer = await startServer(
      configureApp(express(), {
        config,
        clock,
        store: harness.storeA,
        isVercel: true,
        report: () => {},
        provider,
        renderers: {
          svg: () => '<svg>'.padEnd(WIDGET_LIMITS.maxImageBytes + 128, ' '),
        },
      }),
    )
    servers.push(oversizedSvgServer.server)

    const overLimit = await fetch(
      `${oversizedSvgServer.origin}/widget.svg?user=u_${batchTag}_1&count=1&width=600`,
      { headers: { 'x-vercel-forwarded-for': '203.0.113.200' } },
    )
    expect(overLimit.status).toBe(500)
    const body = (await overLimit.json()) as { error: { code: string } }
    expect(body.error.code).toBe('RENDER_LIMIT_EXCEEDED')
  })
})
