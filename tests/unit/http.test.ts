import { createHash } from 'node:crypto'
import express from 'express'
import { describe, expect, it, vi } from 'vitest'
import type { AppConfig } from '../../src/config.js'
import { configureApp, type HttpDependencies } from '../../src/http/app.js'
import { renderSvg } from '../../src/render/svg.js'
import { ServiceError } from '../../src/service/errors.js'
import type { Snapshot } from '../../src/shared/model.js'
import { FakeClock } from '../helpers/fake-clock.js'
import { FakeStore } from '../helpers/fake-store.js'
import { requestApp } from '../helpers/http-fixture.js'
import { serviceConfig, syntheticSnapshot } from '../helpers/service-fixture.js'

function context(
  overrides: Partial<AppConfig> = {},
  renderers?: HttpDependencies['renderers'],
) {
  const clock = new FakeClock()
  const store = new FakeStore(clock)
  const provider = vi.fn<(user: string) => Promise<Snapshot>>(async (user) =>
    syntheticSnapshot(clock, user),
  )
  const report = vi.fn()
  const config = serviceConfig(overrides)
  const app = configureApp(express(), {
    config,
    clock,
    store,
    provider,
    report,
    isVercel: false,
    ...(renderers === undefined ? {} : { renderers }),
  })
  const request = (
    url: string,
    method = 'GET',
    headers: Record<string, string> = {},
  ) => requestApp(app, url, method, headers)
  return { app, clock, store, provider, report, config, request }
}

describe('HTTP routes and methods', () => {
  it.each([
    ['/', 'text/html; charset=utf-8'],
    ['/health', 'application/json; charset=utf-8'],
    ['/api/recent?user=demo', 'application/json; charset=utf-8'],
    ['/widget.svg?user=demo', 'image/svg+xml; charset=utf-8'],
    ['/widget.png?user=demo', 'image/png'],
    ['/embed?user=demo', 'text/html; charset=utf-8'],
  ])(
    'serves GET and HEAD for %s with matching metadata',
    async (url, contentType) => {
      const { request, provider } = context()
      const get = await request(url)
      const head = await request(url, 'HEAD')
      expect(get.status).toBe(200)
      expect(head.status).toBe(200)
      expect(get.headers.get('content-type')).toBe(contentType)
      for (const name of [
        'content-type',
        'content-length',
        'cache-control',
        'vercel-cdn-cache-control',
        'etag',
        'content-security-policy',
      ]) {
        expect(head.headers.get(name)).toBe(get.headers.get(name))
      }
      expect(get.body.length).toBeGreaterThan(0)
      expect(head.body.length).toBe(0)
      expect(provider).toHaveBeenCalledTimes(
        url === '/' || url === '/health' ? 0 : 1,
      )
    },
  )

  it('returns real PNG bytes and the full public JSON shape', async () => {
    const { request } = context()
    const png = await request('/widget.png?user=demo&count=1&width=320')
    expect([...png.body.subarray(0, 8)]).toEqual([
      137, 80, 78, 71, 13, 10, 26, 10,
    ])
    expect(png.body.readUInt32BE(16)).toBe(640)
    expect(png.body.readUInt32BE(20)).toBe(600)
    const json = await request('/api/recent?user=demo')
    expect(JSON.parse(json.text)).toMatchObject({
      user: 'demo',
      state: 'playing',
      requestedCount: 10,
      lastSeenPlaying: null,
      warning: null,
    })
    expect(JSON.parse(json.text).recentTracks).toHaveLength(10)
  })

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    it.each([
      '/',
      '/health',
      '/api/recent',
      '/widget.svg',
      '/widget.png',
      '/embed',
    ])(`rejects ${method} on %s without doing provider work`, async (path) => {
      const { request, provider } = context()
      const result = await request(path, method)
      expect(result.status).toBe(405)
      expect(result.headers.get('allow')).toBe('GET, HEAD')
      expect(result.headers.get('cache-control')).toBe('no-store')
      expect(provider).not.toHaveBeenCalled()
    })
  }

  it.each(['/missing', '/HEALTH', '/health/', '/widget.svg/extra'])(
    'returns 404 for %s, including non-GET methods',
    async (path) => {
      const { request, provider } = context()
      for (const method of ['GET', 'HEAD', 'POST']) {
        const result = await request(path, method)
        expect(result.status).toBe(404)
        expect(result.headers.get('etag')).toBeNull()
        expect(result.body.length === 0).toBe(method === 'HEAD')
      }
      expect(provider).not.toHaveBeenCalled()
    },
  )

  it.each([
    '/api/recent',
    '/api/recent?user=demo&theme=dark',
    '/widget.svg?user=demo&count=0',
    '/widget.png?user=demo&width=321',
    '/embed?user=demo&user=other',
    '/embed?user=demo&extra=1',
  ])(
    'rejects invalid parameters before limiter/provider access: %s',
    async (url) => {
      const { request, store, provider } = context()
      const limiter = vi.spyOn(store, 'consumeWindow')
      const result = await request(url)
      expect(result.status).toBe(400)
      expect(limiter).not.toHaveBeenCalled()
      expect(provider).not.toHaveBeenCalled()
    },
  )

  it('rejects overlong requests before dispatch', async () => {
    const { request, provider } = context()
    const result = await request(`/${'a'.repeat(2048)}`)
    expect(result.status).toBe(414)
    expect(JSON.parse(result.text).error.code).toBe('INVALID_REQUEST')
    expect(provider).not.toHaveBeenCalled()
  })
})

describe('security and service state', () => {
  it.each([
    '/',
    '/health',
    '/api/recent?user=demo',
    '/widget.svg?user=demo',
    '/embed?user=demo',
    '/missing',
  ])('sets safe headers without breaking embed framing: %s', async (url) => {
    const result = await context().request(url)
    expect(result.headers.get('x-content-type-options')).toBe('nosniff')
    expect(result.headers.get('referrer-policy')).toBe('no-referrer')
    expect(result.headers.has('x-powered-by')).toBe(false)
    expect(result.headers.has('access-control-allow-origin')).toBe(false)
    const csp = result.headers.get('content-security-policy')
    for (const directive of [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
    ])
      expect(csp).toContain(directive)
    if (url.startsWith('/embed?')) {
      expect(csp).toContain('frame-ancestors *')
      expect(result.headers.has('x-frame-options')).toBe(false)
    } else {
      expect(csp).toContain("frame-ancestors 'none'")
      expect(result.headers.get('x-frame-options')).toBe('DENY')
    }
  })

  it('uses configured links rather than hostile Host/forwarded headers', async () => {
    const { request } = context()
    const result = await request('/', 'GET', {
      host: 'evil.example',
      'x-forwarded-host': 'evil.example',
    })
    expect(result.text).toContain('data-public-origin="https://widget.example"')
    expect(result.text).not.toContain('evil.example')
  })

  it.each([
    '/health',
    '/api/recent?user=demo',
    '/widget.svg?user=demo',
    '/widget.png?user=demo',
    '/embed?user=demo',
  ])('returns maintenance on %s without storage/provider work', async (url) => {
    const { request, provider, store } = context({ serviceEnabled: false })
    const limiter = vi.spyOn(store, 'consumeWindow')
    for (const method of ['GET', 'HEAD']) {
      const result = await request(url, method)
      expect(result.status).toBe(503)
      expect(result.headers.get('cache-control')).toBe('no-store')
      expect(result.headers.get('vercel-cdn-cache-control')).toBe('no-store')
    }
    expect(limiter).not.toHaveBeenCalled()
    expect(provider).not.toHaveBeenCalled()
  })

  it('keeps the configurator available in maintenance and configuration-failure states', async () => {
    const normal = await context({ serviceEnabled: false }).request('/')
    expect(normal.status).toBe(200)
    expect(normal.text).toContain('<fieldset disabled>')
    const app = configureApp(express(), null)
    expect((await requestApp(app, '/')).text).toContain(
      'data-service-enabled="false"',
    )
    expect((await requestApp(app, '/health')).status).toBe(503)
    expect((await requestApp(app, '/api/recent?user=demo')).status).toBe(503)
    expect(
      (await requestApp(app, '/api/recent?user=demo&count=0')).status,
    ).toBe(400)
  })

  it('does not claim upstream health or reveal configuration', async () => {
    const { request, provider } = context()
    const result = await request('/health')
    expect(JSON.parse(result.text)).toEqual({ status: 'ready' })
    expect(provider).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['upstream_transient', 503, 'UPSTREAM_UNAVAILABLE'],
    ['upstream_invalid', 502, 'UPSTREAM_INVALID_RESPONSE'],
    ['operator', 503, 'SERVICE_UNAVAILABLE'],
    ['render_limit', 500, 'RENDER_LIMIT_EXCEEDED'],
    ['internal', 500, 'INTERNAL_ERROR'],
  ] as const)('maps %s to a safe %i response', async (kind, status, code) => {
    const { request, provider } = context()
    provider.mockRejectedValue(new ServiceError(kind))
    const result = await request('/api/recent?user=demo')
    expect(result.status).toBe(status)
    expect(JSON.parse(result.text)).toEqual({
      error: {
        code,
        message: new ServiceError(kind).message,
        retryAfterSeconds: null,
      },
    })
  })

  it('preserves Retry-After and non-2xx status in unavailable HTML', async () => {
    const { request, provider } = context()
    provider.mockRejectedValue(new ServiceError('upstream_rate_limit', 90_000))
    const result = await request('/embed?user=demo')
    expect(result.status).toBe(503)
    expect(result.headers.get('retry-after')).toBe('90')
    expect(result.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(result.text).toContain('Listening data unavailable')
    expect(result.text).toContain('data-retry-at="2026-10-01T00:01:30.000Z"')
    expect(result.text).not.toContain('Synthetic')
  })

  it("does not fall through to Express's stack-trace page when error reporting fails", async () => {
    const fixture = context()
    fixture.provider.mockRejectedValue(new ServiceError('upstream_transient'))
    const app = configureApp(express(), {
      config: fixture.config,
      clock: fixture.clock,
      store: fixture.store,
      provider: fixture.provider,
      report: () => {
        throw new Error('synthetic-private-report')
      },
    })
    const result = await requestApp(app, '/api/recent?user=demo')
    expect(result.status).toBe(500)
    expect(result.text).not.toContain('synthetic-private-report')
    expect(result.headers.get('content-type')).toBe(
      'application/json; charset=utf-8',
    )
  })

  it('sanitises renderer faults instead of returning a successful card or raw error', async () => {
    const fail = () => {
      throw new Error(
        'synthetic-private-key https://secret.example/request?ip=192.0.2.10',
      )
    }
    const { request, report } = context({}, { svg: fail, html: fail })
    const image = await request('/widget.svg?user=demo')
    const html = await request('/embed?user=demo')
    expect(image.status).toBe(500)
    expect(html.status).toBe(500)
    const evidence = JSON.stringify([image.text, html.text, report.mock.calls])
    for (const secret of [
      'synthetic-private-key',
      'secret.example',
      '192.0.2.10',
      'user=demo',
    ])
      expect(evidence).not.toContain(secret)
    expect(JSON.parse(image.text).error.code).toBe('INTERNAL_ERROR')
  })

  it('applies the same client budget to HEAD and conditional requests', async () => {
    const { request, provider } = context()
    for (let index = 0; index < 120; index++) {
      expect(
        (
          await request(
            '/api/recent?user=demo',
            index % 2 === 0 ? 'HEAD' : 'GET',
            {
              'if-none-match': '*',
            },
          )
        ).status,
      ).toBe(200)
    }
    const refused = await request('/api/recent?user=demo')
    expect(refused.status).toBe(429)
    expect(refused.headers.get('retry-after')).toBe('60')
    expect(JSON.parse(refused.text).error.code).toBe('CLIENT_RATE_LIMITED')
    expect(provider).toHaveBeenCalledOnce()
  })
})

describe('image caching and deadlines', () => {
  it('hashes final bytes and returns explicit fresh-only 304 responses', async () => {
    const { request, clock } = context()
    const first = await request('/widget.svg?user=demo')
    const expected = `"${createHash('sha256').update(first.body).digest('hex')}"`
    expect(first.headers.get('etag')).toBe(expected)
    expect(first.headers.get('cache-control')).toBe(
      'public, max-age=0, must-revalidate',
    )
    expect(first.headers.get('vercel-cdn-cache-control')).toBe(
      'public, s-maxage=30',
    )
    clock.advance(1000)
    for (const tag of [
      expected,
      `W/${expected}`,
      `"other", ${expected}`,
      '*',
    ]) {
      const result = await request('/widget.svg?user=demo', 'GET', {
        'if-none-match': tag,
      })
      expect(result.status).toBe(304)
      expect(result.body.length).toBe(0)
      expect(result.headers.get('etag')).toBe(expected)
      expect(result.headers.get('vercel-cdn-cache-control')).toBe(
        'public, s-maxage=29',
      )
    }
    expect(
      (
        await request('/widget.svg?user=demo', 'GET', {
          'if-none-match': '"wrong"',
        })
      ).status,
    ).toBe(200)
    expect(
      (await request('/api/recent?user=demo', 'GET', { 'if-none-match': '*' }))
        .status,
    ).toBe(200)
  })

  it('shares data across representations without renewing its timestamp', async () => {
    const { request, clock, provider } = context()
    const original = await request('/widget.svg?user=demo')
    clock.advance(5000)
    const other = await request(
      '/widget.svg?user=demo&theme=light&count=1&width=320',
    )
    expect(other.headers.get('etag')).not.toBe(original.headers.get('etag'))
    expect(other.headers.get('vercel-cdn-cache-control')).toBe(
      'public, s-maxage=25',
    )
    expect(other.text).toContain('data-fetched-at="2026-10-01T00:00:00.000Z"')
    await request('/embed?user=demo')
    expect(provider).toHaveBeenCalledOnce()
  })

  it('never returns 304 or cacheable output for stale data', async () => {
    const { request, clock, provider } = context()
    await request('/widget.svg?user=demo')
    clock.advance(30_000)
    provider.mockRejectedValue(new ServiceError('upstream_transient'))
    const stale = await request('/widget.svg?user=demo', 'GET', {
      'if-none-match': '*',
    })
    expect(stale.status).toBe(200)
    expect(stale.headers.get('cache-control')).toBe('no-store')
    expect(stale.headers.get('vercel-cdn-cache-control')).toBe('no-store')
    expect(stale.headers.get('etag')).toBeNull()
    expect(stale.text).toContain('Last seen playing')
    expect(stale.text).not.toContain('Now playing')
  })

  it('does not cache non-cacheable observations or a fractional remaining lifetime', async () => {
    const { request, provider, clock } = context()
    const snapshot = syntheticSnapshot(clock)
    provider.mockResolvedValue({
      ...snapshot,
      cacheable: false,
      expiresAt: snapshot.freshUntil,
    })
    const nonCacheable = await request('/widget.svg?user=demo', 'GET', {
      'if-none-match': '*',
    })
    expect(nonCacheable.status).toBe(200)
    expect(nonCacheable.headers.get('etag')).toBeNull()
    const fresh = context()
    await fresh.request('/api/recent?user=demo')
    fresh.clock.advance(29_001)
    const fraction = await fresh.request('/widget.svg?user=demo', 'GET', {
      'if-none-match': '*',
    })
    expect(fraction.status).toBe(200)
    expect(fraction.headers.get('cache-control')).toBe('no-store')
    expect(fraction.headers.get('etag')).toBeNull()
  })

  it('re-renders when shaping crosses freshness and fails when it crosses retention', async () => {
    const svg = vi.fn(renderSvg)
    const fixture = context({}, { svg })
    svg.mockImplementationOnce((data, options, dependencies) => {
      const body = renderSvg(data, options, dependencies)
      fixture.clock.advance(30_000)
      return body
    })
    const stale = await fixture.request('/widget.svg?user=demo')
    expect(stale.status).toBe(200)
    expect(stale.text).toContain('Last seen playing')
    expect(stale.text).not.toContain('Now playing')
    expect(svg).toHaveBeenCalledTimes(2)
    expect(stale.headers.get('etag')).toBeNull()
    const expired = context(
      {},
      {
        svg: (data, options, dependencies) => {
          const body = renderSvg(data, options, dependencies)
          expired.clock.advance(300_000)
          return body
        },
      },
    )
    const result = await expired.request('/widget.svg?user=demo')
    expect(result.status).toBe(503)
    expect(result.text).not.toContain('Synthetic')
    expect(result.headers.get('etag')).toBeNull()
  })
})
