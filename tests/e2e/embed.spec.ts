import { expect, test } from '@playwright/test'
import { FIXED_TIME } from '../helpers/fake-clock.js'

const origin = 'http://127.0.0.1:3100'

test.describe('live HTML embed and no-JavaScript presentation', () => {
  let externalRequests: string[] = []

  test.beforeEach(async ({ context }) => {
    externalRequests = []
    await context.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === origin) {
        return route.continue()
      }
      externalRequests.push(route.request().url())
      return route.abort()
    })
  })

  test.afterEach(() => {
    expect(externalRequests).toEqual([])
  })

  test('renders all five states, enforces >=4.5:1 normal-text contrast, escapes untrusted text and fits without overflow', async ({
    page,
    viewport,
  }) => {
    const width = viewport?.width ?? 600
    await page.clock.install({ time: new Date(FIXED_TIME) })

    for (const theme of ['dark', 'light'] as const) {
      const response = await page.goto(
        `${origin}/embed?user=demo&count=2&theme=${theme}&width=${width}`,
      )
      expect(response?.status()).toBe(200)
      await expect(page.locator('#lastfm-widget')).toHaveAttribute(
        'data-state',
        'playing',
      )
      await expect(page.locator('template#widget-data')).toHaveCount(0)
      await expect(page.locator('#current-heading')).toHaveText('Now playing')
      await expect(page.locator('#recent-tracks > li')).toHaveCount(2)
      await expect(page.locator('#fetch-time')).toContainText(
        '2026-10-01 00:00:00 UTC',
      )
      expect(
        await page.evaluate(() => {
          const widget = document.querySelector<HTMLElement>('#lastfm-widget')
          return (
            document.documentElement.scrollWidth <= window.innerWidth &&
            widget !== null &&
            widget.offsetHeight === 360 &&
            widget.scrollHeight <= widget.clientHeight
          )
        }),
      ).toBe(true)

      const contrast = await page.evaluate(() => {
        function parseRgb(value: string): [number, number, number] {
          const match = value.match(/\d+(\.\d+)?/gu)
          if (!match || match.length < 3) {
            throw new Error(`Unexpected CSS colour: ${value}`)
          }
          return [Number(match[0]), Number(match[1]), Number(match[2])]
        }
        function luminance([r, g, b]: [number, number, number]): number {
          const channel = (value: number) => {
            const srgb = value / 255
            return srgb <= 0.03928
              ? srgb / 12.92
              : ((srgb + 0.055) / 1.055) ** 2.4
          }
          return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
        }
        function ratio(first: string, second: string): number {
          const l1 = luminance(parseRgb(first))
          const l2 = luminance(parseRgb(second))
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
        }
        const widget = document.querySelector<HTMLElement>('#lastfm-widget')
        const title = document.querySelector<HTMLElement>('.track-title')
        const metadata = document.querySelector<HTMLElement>('.track-metadata')
        const link = document.querySelector<HTMLElement>('#account-heading a')
        if (!widget || !title || !metadata || !link) {
          throw new Error(
            'Missing expected widget elements for contrast measurement.',
          )
        }
        const background = getComputedStyle(widget).backgroundColor
        return {
          title: ratio(getComputedStyle(title).color, background),
          metadata: ratio(getComputedStyle(metadata).color, background),
          link: ratio(getComputedStyle(link).color, background),
        }
      })

      expect(contrast.title).toBeGreaterThanOrEqual(4.5)
      expect(contrast.metadata).toBeGreaterThanOrEqual(4.5)
      expect(contrast.link).toBeGreaterThanOrEqual(4.5)
    }

    for (const item of [
      { user: 'idle', state: 'idle', heading: 'Not playing', count: 2 },
      { user: 'empty', state: 'empty', heading: 'No recent tracks', count: 0 },
      { user: 'stale', state: 'stale', heading: 'Last seen playing', count: 2 },
    ]) {
      const response = await page.goto(
        `${origin}/embed?user=${item.user}&count=2&theme=dark&width=${width}`,
      )
      expect(response?.status()).toBe(200)
      await expect(page.locator('#lastfm-widget')).toHaveAttribute(
        'data-state',
        item.state,
      )
      await expect(page.locator('#current-heading')).toHaveText(item.heading)
      await expect(page.locator('#recent-tracks > li')).toHaveCount(item.count)
      expect(
        await page.evaluate(() => {
          const widget = document.querySelector<HTMLElement>('#lastfm-widget')
          return (
            widget !== null &&
            widget.offsetHeight === 360 &&
            widget.scrollHeight <= widget.clientHeight
          )
        }),
      ).toBe(true)
    }

    const unavailable = await page.goto(
      `${origin}/embed?user=unavailable&count=2&theme=dark&width=${width}`,
    )
    expect(unavailable?.status()).toBe(503)
    await expect(page.locator('#lastfm-widget')).toHaveAttribute(
      'data-state',
      'unavailable',
    )
    await expect(page.locator('#lastfm-widget')).toHaveAttribute(
      'data-retry-at',
      '2026-10-01T00:00:45.000Z',
    )
    await expect(page.locator('#fetch-time')).toHaveText(
      'No successful check available',
    )

    await page.goto(
      `${origin}/embed?user=unicode&count=1&theme=dark&width=${width}`,
    )
    await expect(page.locator('#recent-tracks .track-title')).toContainText(
      'Signal & "echo" <test> \u65e5\u672c\u8a9e e\u0301 \u{1f989}',
    )
    await expect(
      page.locator(
        '#recent-tracks test, #recent-tracks script, #recent-tracks img',
      ),
    ).toHaveCount(0)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)

    await page.goto(
      `${origin}/embed?user=unsafe-link&count=1&theme=dark&width=${width}`,
    )
    await expect(page.locator('#current-track a')).toHaveCount(0)
    await expect(page.locator('#recent-tracks a')).toHaveCount(1)

    await page.goto(
      `${origin}/embed?user=long-text&count=1&theme=dark&width=${width}`,
    )
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)
  })

  test('renders useful initial HTML when JavaScript is disabled', async ({
    browser,
    viewport,
  }) => {
    const width = viewport?.width ?? 600
    const context = await browser.newContext({
      javaScriptEnabled: false,
      viewport: { width, height: 960 },
    })
    try {
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue()
          : route.abort(),
      )
      const page = await context.newPage()
      const response = await page.goto(
        `${origin}/embed?user=unicode&count=1&width=${width}`,
      )
      expect(response?.status()).toBe(200)
      await expect(page.locator('#recent-tracks > li')).toHaveCount(1)
      await expect(page.locator('#recent-tracks .track-title')).toContainText(
        'Signal & "echo" <test> \u65e5\u672c\u8a9e e\u0301 \u{1f989}',
      )
      await expect(page.locator('#fetch-time')).toContainText(
        '2026-10-01 00:00:00 UTC',
      )
      await expect(page.locator('footer')).toContainText('Data from Last.fm')
    } finally {
      await context.close()
    }
  })

  test('polls while visible, pauses when hidden, honours Retry-After and expires freshness and retention on schedule', async ({
    page,
    viewport,
  }) => {
    const width = viewport?.width ?? 600
    const fixedMs = Date.parse(FIXED_TIME)
    await page.clock.install({ time: new Date(fixedMs) })

    let pollCount = 0
    let mode: 'idle' | 'fail' | 'retry-after' = 'idle'
    await page.route(`${origin}/api/recent*`, async (route) => {
      pollCount += 1
      if (mode === 'fail') {
        await route.fulfill({
          status: 503,
          contentType: 'application/json; charset=utf-8',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            error: {
              code: 'UPSTREAM_UNAVAILABLE',
              message: 'Unavailable',
              retryAfterSeconds: null,
            },
          }),
        })
        return
      }
      if (mode === 'retry-after') {
        await route.fulfill({
          status: 503,
          contentType: 'application/json; charset=utf-8',
          headers: { 'Cache-Control': 'no-store', 'Retry-After': '90' },
          body: JSON.stringify({
            error: {
              code: 'UPSTREAM_UNAVAILABLE',
              message: 'Rate limited',
              retryAfterSeconds: 90,
            },
          }),
        })
        return
      }
      const response = await page.request.get(
        `${origin}/api/recent?user=idle&count=1`,
      )
      const body = (await response.json()) as Record<string, unknown>
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          ...body,
          user: 'demo',
          profileUrl: 'https://www.last.fm/user/demo',
          fetchedAt: '2026-10-01T00:05:00.000Z',
          freshUntil: '2026-10-01T00:05:30.000Z',
          expiresAt: '2026-10-01T00:10:00.000Z',
        }),
      })
    })

    await page.goto(`${origin}/embed?user=demo&count=1&width=${width}`)
    await expect(page.locator('#current-heading')).toHaveText('Now playing')
    expect(pollCount).toBe(0)

    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => true,
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.clock.runFor(60_000)
    expect(pollCount).toBe(0)

    mode = 'retry-after'
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => false,
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.locator('#current-heading')).toHaveText(
      'Last seen playing',
    )
    await expect(page.locator('#lastfm-widget')).toHaveAttribute(
      'data-state',
      'stale',
    )
    await expect(page.locator('#widget-status')).toContainText(
      'Refresh failed.',
    )
    expect(pollCount).toBe(1)

    await page.clock.runFor(60_000)
    expect(pollCount).toBe(1)

    mode = 'fail'
    await page.clock.runFor(30_000)
    await expect.poll(() => pollCount).toBe(2)
    await expect(page.locator('#widget-status')).toContainText(
      'Refresh failed.',
    )

    await page.clock.runFor(150_000)
    await expect(page.locator('#lastfm-widget')).toHaveAttribute(
      'data-state',
      'unavailable',
    )
    await expect(page.locator('#recent-tracks > li')).toHaveCount(0)
    await expect(page.locator('#fetch-time')).toContainText(
      '2026-10-01 00:00:00 UTC',
    )

    const beforeRecovery = pollCount
    mode = 'idle'
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => true,
      })
      document.dispatchEvent(new Event('visibilitychange'))
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => false,
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => pollCount).toBe(beforeRecovery + 1)
    await expect(page.locator('#lastfm-widget')).toHaveAttribute(
      'data-state',
      'idle',
    )
    await expect(page.locator('#current-heading')).toHaveText('Not playing')
    await expect(page.locator('#recent-tracks > li')).toHaveCount(1)
  })
})
