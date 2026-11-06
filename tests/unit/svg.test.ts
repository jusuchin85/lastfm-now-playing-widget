import { Buffer } from 'node:buffer'
import { Resvg } from '@resvg/resvg-js'
import { describe, expect, it, vi } from 'vitest'
import { normaliseRecentTracks } from '../../src/lastfm/normalise.js'
import { assertImageSize } from '../../src/render/common.js'
import { escapeXml, renderSvg } from '../../src/render/svg.js'
import { fitText, loadFont, textToPaths } from '../../src/render/text.js'
import type { WidgetData } from '../../src/shared/model.js'
import { parseWidgetOptions, WIDGET_LIMITS } from '../../src/shared/options.js'
import { STATE_LABELS, THEME_PALETTES } from '../../src/shared/presentation.js'
import { getLastfmFixture } from '../fixtures/lastfm.js'
import { FIXED_TIME } from '../helpers/fake-clock.js'
import {
  displayFixture,
  playingWidget,
  RENDER_CASES,
  RENDER_TIME,
} from '../helpers/render-fixture.js'

const options = parseWidgetOptions('/?user=demo')
const dependencies = () => ({ now: RENDER_TIME, report: vi.fn() })

describe('font layout', () => {
  it('loads the pinned font once and uses its proportional metrics', () => {
    expect(loadFont()).toBe(loadFont())
    expect(loadFont().postscriptName).toBe('NotoSansCJKjp-Regular')
    expect(fitText('WWW', 200, 16).width).toBeGreaterThan(
      fitText('iii', 200, 16).width,
    )
  })

  it('fits at complete grapheme boundaries rather than character counts', () => {
    const value = 'q\u0301'.repeat(100)
    const fitted = fitText(value, 90, 16)
    expect(fitted.truncated).toBe(true)
    expect(fitted.text).toMatch(/^(?:q\u0301)+\.\.\.$/u)
    expect(fitted.width).toBeLessThanOrEqual(90)
    expect(value).toBe('q\u0301'.repeat(100))
  })

  it('includes glyph overhangs and normalises only the image display text', () => {
    const fitted = fitText('q\u0301', 100, 16)
    expect(fitted.width).toBeGreaterThan(fitted.run.advanceWidth * fitted.scale)
    expect(fitted.width).toBeCloseTo(fitted.run.bbox.maxX * fitted.scale)
    expect(fitText('e\u0301', 100, 16).text).toBe('\u00e9')
  })

  it('renders Japanese glyphs and substitutes unsupported graphemes without logging text', () => {
    const report = vi.fn()
    const japanese = fitText('\u65e5\u672c\u8a9e', 200, 16, loadFont(), report)
    expect(japanese.text).toBe('\u65e5\u672c\u8a9e')
    expect(japanese.run.glyphs.every((glyph) => glyph.id !== 0)).toBe(true)
    const missing = fitText(
      'A \u{1f989} \u{1f468}\u200d\u{1f469}\u200d\u{1f467} B',
      200,
      16,
      loadFont(),
      report,
    )
    expect(missing.text).toBe('A ? ? B')
    expect(report.mock.calls).toEqual([
      [{ event: 'RENDER_GLYPH_UNSUPPORTED', count: 2 }],
    ])
  })

  it('honours both advances and both offsets without transforming cached paths', () => {
    const fitted = fitText('AB', 200, 10)
    fitted.run.positions[0] = {
      xAdvance: 100,
      yAdvance: 200,
      xOffset: 5,
      yOffset: 7,
    }
    fitted.run.positions[1] = {
      xAdvance: 300,
      yAdvance: 0,
      xOffset: 13,
      yOffset: 11,
    }
    const definitions = new Map<number, string>()
    const paths = textToPaths(fitted, 12, 30, definitions)
    expect(paths).toContain(
      'transform="translate(12.05 29.93) scale(0.01 -0.01)"',
    )
    expect(paths).toContain(
      'transform="translate(13.13 27.89) scale(0.01 -0.01)"',
    )
    expect(definitions.size).toBe(2)
    expect(textToPaths(fitted, 12, 30, definitions)).toBe(paths)
    expect(definitions.size).toBe(2)
  })

  it('allows empty text, but fails explicitly if even the ellipsis cannot fit', () => {
    const empty = fitText('', 0, 16)
    expect(empty.width).toBe(0)
    expect(textToPaths(empty, 0, 0, new Map())).toBe('')
    expect(() => fitText('Signal', 1, 16)).toThrow(RangeError)
    expect(() => fitText('Signal', NaN, 16)).toThrow(RangeError)
    expect(() => fitText('Signal', 100, 0)).toThrow(RangeError)
  })
})

describe('SVG cards', () => {
  it.each(RENDER_CASES)(
    'renders $state with $options',
    ({ state, options: variant }) => {
      const data = displayFixture(state, variant.count)
      const svg = renderSvg(data, variant, dependencies())
      const height = 240 + 60 * variant.count
      expect(svg).toContain(`width="${variant.width}" height="${height}"`)
      expect(svg).toContain(`viewBox="0 0 ${variant.width} ${height}"`)
      expect(svg).toContain(`data-state="${state}"`)
      expect(svg).toContain(STATE_LABELS[state])
      expect(svg).toContain(
        `fill="${THEME_PALETTES[variant.theme].background}"`,
      )
      expect(svg).toContain(
        'role="img" aria-labelledby="widget-title widget-description"',
      )
      expect(svg).toContain('Data from Last.fm.')
      expect(svg.match(/data-row="[0-9]+"/gu) ?? []).toHaveLength(
        data?.recentTracks.length ?? 0,
      )
      expect(Buffer.byteLength(svg)).toBeLessThanOrEqual(
        WIDGET_LIMITS.maxImageBytes,
      )
      expect(svg).not.toMatch(
        /<(?:script|foreignObject|image|text|a|style)\b/iu,
      )
      const parsed = new Resvg(svg, {
        font: { loadSystemFonts: false },
        logLevel: 'off',
      })
      expect(parsed.width).toBe(variant.width)
      expect(parsed.height).toBe(height)
      expect(parsed.imagesToResolve()).toEqual([])
    },
  )

  it('defines glyphs once and uses only local fragment references', () => {
    const svg = renderSvg(
      playingWidget(20),
      { ...options, count: 20 },
      dependencies(),
    )
    const definitions = Array.from(
      svg.matchAll(/<path id="(glyph-[0-9]+)"/gu),
      ([, id]) => id,
    )
    const references = Array.from(
      svg.matchAll(/<use href="#(glyph-[0-9]+)"/gu),
      ([, id]) => id,
    )
    expect(definitions.length).toBeGreaterThan(0)
    expect(new Set(definitions).size).toBe(definitions.length)
    expect(references.length).toBeGreaterThan(definitions.length)
    for (const reference of references) {
      expect(definitions).toContain(reference)
    }
    expect(svg.match(/<use\b/gu)).toHaveLength(references.length)
    expect(svg).not.toMatch(/(?:href|src)="(?:https?:|data:|file:|\/\/)/iu)
  })

  it('produces deterministic bytes without mutating data or resetting its observation time', () => {
    const data = playingWidget()
    const before = structuredClone(data)
    const svg = renderSvg(data, options, dependencies())
    expect(
      renderSvg(data, options, {
        ...dependencies(),
        now: RENDER_TIME + 10_000,
      }),
    ).toBe(svg)
    expect(data).toEqual(before)
    expect(svg).toContain(`data-fetched-at="${FIXED_TIME}"`)
    expect(svg).toContain('Checked 2026-10-01 00:00:00 UTC')
  })

  it('changes active content at freshness and removes all listening content at expiry', () => {
    const data = playingWidget()
    const stale = renderSvg(data, options, {
      ...dependencies(),
      now: Date.parse(data.freshUntil),
    })
    expect(stale).toContain('data-state="stale"')
    expect(stale).toContain('Last seen playing')
    expect(stale).not.toContain('Now playing')
    const unavailable = renderSvg(data, options, {
      ...dependencies(),
      now: Date.parse(data.expiresAt),
    })
    expect(unavailable).toContain('data-state="unavailable"')
    expect(unavailable).not.toContain(data.nowPlaying.title)
    expect(unavailable).not.toContain('Synthetic Signal')
    expect(unavailable).not.toContain('data-row="')
    expect(unavailable).toContain(`data-fetched-at="${FIXED_TIME}"`)
  })

  it.each(['singleton', 'duplicatePlays', 'longText', 'unicode'] as const)(
    'preserves full descriptions and genuine rows from the %s fixture',
    (fixture) => {
      const snapshot = normaliseRecentTracks(
        getLastfmFixture(fixture),
        'demo',
        RENDER_TIME,
      )
      const data: WidgetData = {
        ...playingWidget(),
        state: 'idle',
        nowPlaying: null,
        recentTracks: snapshot.recentTracks,
      }
      const report = vi.fn()
      const svg = renderSvg(data, options, { now: RENDER_TIME, report })
      for (const track of snapshot.recentTracks) {
        expect(svg).toContain(escapeXml(track.title))
        expect(svg).toContain(escapeXml(track.artist))
      }
      expect(svg).toContain('height="840"')
      expect(svg.match(/data-row="[0-9]+"/gu)).toHaveLength(
        snapshot.recentTracks.length,
      )
      if (fixture === 'unicode') {
        expect(report).toHaveBeenCalledWith({
          event: 'RENDER_GLYPH_UNSUPPORTED',
          count: 1,
        })
        expect(svg).toContain('e\u0301 \u{1f989}')
      }
    },
  )

  it('escapes every untrusted XML string without emitting injected elements or attributes', () => {
    const malicious = `&"'><script>alert(1)</script><image href="https://evil.example" onload="bad"/>`
    const data = playingWidget()
    const svg = renderSvg(
      {
        ...data,
        nowPlaying: {
          ...data.nowPlaying,
          title: malicious,
          artist: malicious,
          album: malicious,
        },
      },
      options,
      dependencies(),
    )
    expect(svg).toContain(escapeXml(malicious))
    expect(svg).not.toContain('<script')
    expect(svg).not.toContain('<image')
    expect(svg).not.toMatch(/\son[a-z]+="/iu)
    expect(
      () =>
        new Resvg(svg, { font: { loadSystemFonts: false }, logLevel: 'off' }),
    ).not.toThrow()
    expect(escapeXml('&<>"\'\r\n\t')).toBe(
      '&amp;&lt;&gt;&quot;&apos;&#13;&#10;&#9;',
    )
  })

  it.each(['\u0000', '\u001f', '\ud800', '\uffff'])(
    'reports unrepresentable markup text rather than silently losing it: %j',
    (title) => {
      const data = playingWidget()
      const report = vi.fn()
      expect(() =>
        renderSvg(
          { ...data, nowPlaying: { ...data.nowPlaying, title } },
          options,
          {
            now: RENDER_TIME,
            report,
          },
        ),
      ).toThrowError(
        expect.objectContaining({ code: 'INTERNAL_ERROR', status: 500 }),
      )
      expect(report.mock.calls).toEqual([[{ event: 'RENDER_FAILED' }]])
    },
  )

  it('does not serialise incidental credentials or raw renderer failures', () => {
    const data = {
      ...playingWidget(),
      apiKey: 'synthetic-private-key',
      storageToken: 'synthetic-private-token',
    }
    const svg = renderSvg(data, options, dependencies())
    expect(svg).not.toContain('synthetic-private')
    vi.spyOn(loadFont(), 'layout').mockImplementationOnce(() => {
      throw new Error('synthetic-private-key /private/font/path')
    })
    const report = vi.fn()
    const operation = vi.fn(() =>
      renderSvg(data, options, { now: RENDER_TIME, report }),
    )
    expect(operation).toThrowError(
      expect.objectContaining({
        code: 'INTERNAL_ERROR',
        message: 'The listening service encountered an unexpected error.',
      }),
    )
    expect(operation.mock.results[0]?.value).not.toHaveProperty('cause')
    expect(report.mock.calls).toEqual([[{ event: 'RENDER_FAILED' }]])
  })

  it('rejects a mismatched account or row capacity before shaping', () => {
    const layout = vi.spyOn(loadFont(), 'layout')
    expect(() =>
      renderSvg(playingWidget(), { ...options, user: 'other' }, dependencies()),
    ).toThrow()
    expect(() =>
      renderSvg(playingWidget(), { ...options, count: 1 }, dependencies()),
    ).toThrow()
    expect(() =>
      renderSvg(playingWidget(), { ...options, count: 21 }, dependencies()),
    ).toThrow()
    expect(layout).not.toHaveBeenCalled()
  })

  it('enforces the SVG byte limit with an explicit, safe failure', () => {
    const path = loadFont().glyphForCodePoint(100).path
    const oversized = vi
      .spyOn(path, 'toSVG')
      .mockReturnValue(`M0 0${'L0 0'.repeat(600_000)}`)
    const report = vi.fn()
    expect(() =>
      renderSvg(playingWidget(), options, { now: RENDER_TIME, report }),
    ).toThrowError(
      expect.objectContaining({ code: 'RENDER_LIMIT_EXCEEDED', status: 500 }),
    )
    expect(oversized).toHaveBeenCalled()
    expect(report.mock.calls).toEqual([[{ event: 'RENDER_FAILED' }]])
  })

  it('counts UTF-8 bytes and permits exactly the documented size ceiling', () => {
    expect(() =>
      assertImageSize(Buffer.alloc(WIDGET_LIMITS.maxImageBytes)),
    ).not.toThrow()
    expect(() =>
      assertImageSize(Buffer.alloc(WIDGET_LIMITS.maxImageBytes + 1)),
    ).toThrowError(expect.objectContaining({ code: 'RENDER_LIMIT_EXCEEDED' }))
    expect(() => assertImageSize('\u65e5'.repeat(700_000))).toThrow()
  })

  it('renders inline base64 Now Playing cover art and omits non-data artwork URLs', () => {
    const artworkDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const base = playingWidget()
    const withCover: WidgetData = {
      ...base,
      nowPlaying: { ...base.nowPlaying, artworkDataUrl },
    }
    const svg = renderSvg(withCover, options, dependencies())
    expect(svg).toContain('<clipPath id="current-cover-clip">')
    expect(svg).toContain(`<image id="current-cover"`)
    expect(svg).toContain(`href="${artworkDataUrl}"`)
    const parsed = new Resvg(svg, {
      font: { loadSystemFonts: false },
      logLevel: 'off',
    })
    expect(parsed.imagesToResolve()).toEqual([])

    const report = vi.fn()
    const unsafeCover: WidgetData = {
      ...base,
      nowPlaying: {
        ...base.nowPlaying,
        artworkDataUrl:
          'https://lastfm.freetls.fastly.net/i/u/64s/external.png',
      },
    }
    const stripped = renderSvg(unsafeCover, options, {
      now: RENDER_TIME,
      report,
    })
    expect(stripped).not.toContain('<image')
    expect(report).toHaveBeenCalledWith({ event: 'RENDER_LINK_OMITTED' })
  })
})
