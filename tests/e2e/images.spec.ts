import { expect, test } from '@playwright/test'
import { WIDGET_LIMITS } from '../../src/shared/options.js'
import { STATE_LABELS } from '../../src/shared/presentation.js'

const origin = 'http://127.0.0.1:3100'

test.describe('browser SVG and PNG verification', () => {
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

  test('parses self-contained SVG XML across states, themes and counts without external resources', async ({
    page,
    viewport,
  }) => {
    const width = viewport?.width ?? 600
    await page.goto(`${origin}/`)

    const cases = [
      { user: 'demo', state: 'playing' as const, theme: 'dark', count: 1 },
      { user: 'idle', state: 'idle' as const, theme: 'light', count: 10 },
      { user: 'empty', state: 'empty' as const, theme: 'dark', count: 1 },
      { user: 'stale', state: 'stale' as const, theme: 'light', count: 20 },
      { user: 'unicode', state: 'idle' as const, theme: 'dark', count: 1 },
      { user: 'long-text', state: 'idle' as const, theme: 'light', count: 1 },
    ]

    for (const item of cases) {
      const url = `/widget.svg?user=${item.user}&count=${item.count}&theme=${item.theme}&width=${width}`
      const inspected = await page.evaluate(async (targetUrl) => {
        const response = await fetch(targetUrl)
        const text = await response.text()
        const bytes = new TextEncoder().encode(text).byteLength
        const parsed = new DOMParser().parseFromString(text, 'image/svg+xml')
        const svg = parsed.documentElement
        const uses = Array.from(parsed.querySelectorAll('use')).map(
          (node) =>
            node.getAttribute('href') ?? node.getAttribute('xlink:href') ?? '',
        )
        return {
          status: response.status,
          contentType: response.headers.get('content-type'),
          cacheControl: response.headers.get('cache-control'),
          etag: response.headers.get('etag'),
          bytes,
          rootTag: svg.tagName.toLowerCase(),
          parserErrors: parsed.querySelectorAll('parsererror').length,
          width: svg.getAttribute('width'),
          height: svg.getAttribute('height'),
          viewBox: svg.getAttribute('viewBox'),
          role: svg.getAttribute('role'),
          ariaLabelledBy: svg.getAttribute('aria-labelledby'),
          title: parsed.querySelector('#widget-title')?.textContent ?? '',
          desc: parsed.querySelector('#widget-description')?.textContent ?? '',
          forbiddenNodes: parsed.querySelectorAll(
            'script, foreignObject, image, style, iframe, a',
          ).length,
          externalUses: uses.filter((href) => !href.startsWith('#glyph-')),
          useCount: uses.length,
        }
      }, url)

      const expectedHeight = 240 + 60 * item.count
      expect(inspected.status).toBe(200)
      expect(inspected.contentType).toBe('image/svg+xml; charset=utf-8')
      expect(inspected.bytes).toBeLessThanOrEqual(WIDGET_LIMITS.maxImageBytes)
      expect(inspected.parserErrors).toBe(0)
      expect(inspected.rootTag).toBe('svg')
      expect(inspected.width).toBe(String(width))
      expect(inspected.height).toBe(String(expectedHeight))
      expect(inspected.viewBox).toBe(`0 0 ${width} ${expectedHeight}`)
      expect(inspected.role).toBe('img')
      expect(inspected.ariaLabelledBy).toBe('widget-title widget-description')
      expect(inspected.forbiddenNodes).toBe(0)
      expect(inspected.externalUses).toEqual([])
      expect(inspected.useCount).toBeGreaterThan(0)
      expect(inspected.title).toContain(`${item.user} on Last.fm`)
      expect(inspected.title).toContain(STATE_LABELS[item.state])
      expect(inspected.desc).toContain('Data from Last.fm')
      expect(inspected.desc).toContain(' UTC')

      if (item.state === 'stale') {
        expect(inspected.cacheControl).toBe('no-store')
        expect(inspected.etag).toBeNull()
        expect(inspected.desc).toContain(
          'Last seen playing: Synthetic Current Signal',
        )
      } else {
        expect(inspected.cacheControl).toBe(
          'public, max-age=0, must-revalidate',
        )
        expect(inspected.etag).toMatch(/^"[0-9a-f]{64}"$/u)
      }

      if (item.user === 'unicode') {
        expect(inspected.desc).toContain(
          'Signal & "echo" <test> \u65e5\u672c\u8a9e e\u0301 \u{1f989}',
        )
        expect(inspected.desc).toContain('Synthetic Caf\u00e9')
      }
    }
  })

  test('decodes SVG and 2x PNG images in the browser, inspects canvas pixels and preserves determinism', async ({
    page,
    viewport,
  }) => {
    const width = viewport?.width ?? 600
    await page.goto(`${origin}/`)

    for (const theme of ['dark', 'light'] as const) {
      const decoded = await page.evaluate(
        async ({ targetWidth, targetTheme }) => {
          async function loadImage(src: string): Promise<HTMLImageElement> {
            return new Promise((resolve, reject) => {
              const image = new Image()
              image.onload = () => resolve(image)
              image.onerror = () => reject(new Error(`Failed to decode ${src}`))
              image.src = src
            })
          }

          const svgUrl = `/widget.svg?user=demo&count=1&theme=${targetTheme}&width=${targetWidth}`
          const pngUrl = `/widget.png?user=demo&count=1&theme=${targetTheme}&width=${targetWidth}`
          const [svgFirst, svgSecond, pngFirst, pngSecond] = await Promise.all([
            fetch(svgUrl).then((res) => res.text()),
            fetch(svgUrl).then((res) => res.text()),
            fetch(pngUrl).then(
              async (res) => new Uint8Array(await res.arrayBuffer()),
            ),
            fetch(pngUrl).then(
              async (res) => new Uint8Array(await res.arrayBuffer()),
            ),
          ])

          const [svgImage, pngImage] = await Promise.all([
            loadImage(svgUrl),
            loadImage(pngUrl),
          ])
          const canvas = document.createElement('canvas')
          canvas.width = pngImage.naturalWidth
          canvas.height = pngImage.naturalHeight
          const context = canvas.getContext('2d')
          if (context === null) {
            throw new Error('2D canvas context unavailable.')
          }
          context.drawImage(pngImage, 0, 0)
          const corner = Array.from(context.getImageData(36, 36, 1, 1).data)
          const sample = context.getImageData(
            0,
            0,
            canvas.width,
            canvas.height,
          ).data
          let nonBackgroundPixels = 0
          for (let index = 0; index < sample.length; index += 16) {
            if (
              sample[index] !== corner[0] ||
              sample[index + 1] !== corner[1] ||
              sample[index + 2] !== corner[2]
            ) {
              nonBackgroundPixels += 1
            }
          }

          let identicalPng = pngFirst.byteLength === pngSecond.byteLength
          if (identicalPng) {
            for (let index = 0; index < pngFirst.byteLength; index += 1) {
              if (pngFirst[index] !== pngSecond[index]) {
                identicalPng = false
                break
              }
            }
          }

          return {
            svgDeterministic: svgFirst === svgSecond,
            pngDeterministic: identicalPng,
            pngByteLength: pngFirst.byteLength,
            svgNaturalWidth: svgImage.naturalWidth,
            svgNaturalHeight: svgImage.naturalHeight,
            pngNaturalWidth: pngImage.naturalWidth,
            pngNaturalHeight: pngImage.naturalHeight,
            corner,
            nonBackgroundPixels,
          }
        },
        { targetWidth: width, targetTheme: theme },
      )

      expect(decoded.svgDeterministic).toBe(true)
      expect(decoded.pngDeterministic).toBe(true)
      expect(decoded.pngByteLength).toBeLessThanOrEqual(
        WIDGET_LIMITS.maxImageBytes,
      )
      expect(decoded.svgNaturalWidth).toBeGreaterThan(0)
      expect(decoded.svgNaturalHeight).toBeGreaterThan(0)
      expect(decoded.pngNaturalWidth).toBe(width * 2)
      expect(decoded.pngNaturalHeight).toBe(300 * 2)
      expect(decoded.corner).toEqual(
        theme === 'dark' ? [13, 17, 23, 255] : [255, 255, 255, 255],
      )
      expect(decoded.nonBackgroundPixels).toBeGreaterThan(200)
    }
  })

  test('returns explicit non-2xx JSON errors on image routes instead of disguising failures as 200 images', async ({
    page,
    viewport,
  }) => {
    const width = viewport?.width ?? 600
    await page.goto(`${origin}/`)

    const failures = await page.evaluate(async (targetWidth) => {
      const results = []
      for (const path of [
        `/widget.svg?user=unavailable&count=1&width=${targetWidth}`,
        `/widget.png?user=unavailable&count=1&width=${targetWidth}`,
        `/widget.png?user=demo&count=0&width=${targetWidth}`,
      ]) {
        const response = await fetch(path)
        results.push({
          status: response.status,
          contentType: response.headers.get('content-type'),
          cacheControl: response.headers.get('cache-control'),
          retryAfter: response.headers.get('retry-after'),
          body: await response.json(),
        })
      }
      return results
    }, width)

    expect(failures[0]).toEqual({
      status: 503,
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'no-store',
      retryAfter: '45',
      body: {
        error: {
          code: 'UPSTREAM_UNAVAILABLE',
          message: 'Last.fm is temporarily unavailable.',
          retryAfterSeconds: 45,
        },
      },
    })
    expect(failures[1]?.status).toBe(503)
    expect(failures[1]?.contentType).toBe('application/json; charset=utf-8')
    expect(failures[2]?.status).toBe(400)
    expect(failures[2]?.body.error.code).toBe('INVALID_REQUEST')
  })
})
