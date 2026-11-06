import { Buffer } from 'node:buffer'
import { Resvg, type ResvgRenderOptions } from '@resvg/resvg-js'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { renderPng } from '../../src/render/png.js'
import type { WidgetData } from '../../src/shared/model.js'
import { parseWidgetOptions, WIDGET_LIMITS } from '../../src/shared/options.js'
import {
  displayFixture,
  playingWidget,
  RENDER_CASES,
  RENDER_TIME,
} from '../helpers/render-fixture.js'

const constructRenderer = vi.hoisted(() => vi.fn())
vi.mock('@resvg/resvg-js', async (importOriginal) => {
  const native = await importOriginal<typeof import('@resvg/resvg-js')>()
  return {
    ...native,
    // Record options without replacing native rasterisation.
    Resvg: class extends native.Resvg {
      constructor(svg: Buffer | string, options?: ResvgRenderOptions | null) {
        constructRenderer(svg, options)
        super(svg, options)
      }
    },
  }
})

const options = parseWidgetOptions('/?user=demo')
const dependencies = () => ({ now: RENDER_TIME, report: vi.fn() })
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

describe('native PNG rendering', () => {
  it.each(RENDER_CASES)(
    'rasterises $state with $options',
    ({ state, options: variant }) => {
      const bytes = renderPng(
        displayFixture(state, variant.count),
        variant,
        dependencies(),
      )
      expect(bytes.subarray(0, 8)).toEqual(signature)
      expect(bytes.readUInt32BE(8)).toBe(13)
      expect(bytes.toString('ascii', 12, 16)).toBe('IHDR')
      expect(bytes.readUInt32BE(16)).toBe(variant.width * 2)
      expect(bytes.readUInt32BE(20)).toBe((240 + 60 * variant.count) * 2)
      expect(bytes.toString('ascii', bytes.length - 8, bytes.length - 4)).toBe(
        'IEND',
      )
      expect(bytes.length).toBeLessThanOrEqual(WIDGET_LIMITS.maxImageBytes)
    },
  )

  it('returns deterministic bytes from the same internally generated paths', () => {
    const data = playingWidget()
    expect(renderPng(data, options, dependencies())).toEqual(
      renderPng(data, options, dependencies()),
    )
    expectTypeOf(renderPng).parameter(0).toEqualTypeOf<WidgetData | null>()
  })

  it('does not require system fonts or resolve resources', () => {
    const rendered = vi.spyOn(Resvg.prototype, 'render')
    const resources = vi.spyOn(Resvg.prototype, 'imagesToResolve')
    const bytes = renderPng(null, options, dependencies())
    expect(bytes.subarray(0, 8)).toEqual(signature)
    expect(rendered).toHaveBeenCalledOnce()
    expect(resources).toHaveReturnedWith([])
    expect(constructRenderer).toHaveBeenCalledWith(
      expect.stringMatching(/^<svg /u),
      {
        fitTo: { mode: 'zoom', value: 2 },
        font: { loadSystemFonts: false, fontFiles: [], fontDirs: [] },
        logLevel: 'off',
      },
    )
  })

  it('rejects unexpected resource references before rasterisation', () => {
    vi.spyOn(Resvg.prototype, 'imagesToResolve').mockReturnValue([
      'https://invalid.example/font',
    ])
    const rendered = vi.spyOn(Resvg.prototype, 'render')
    const report = vi.fn()
    expect(() =>
      renderPng(playingWidget(), options, { now: RENDER_TIME, report }),
    ).toThrowError(
      expect.objectContaining({ code: 'INTERNAL_ERROR', status: 500 }),
    )
    expect(rendered).not.toHaveBeenCalled()
    expect(report.mock.calls).toEqual([[{ event: 'RENDER_FAILED' }]])
  })

  it('does not expose native-renderer error messages', () => {
    vi.spyOn(Resvg.prototype, 'render').mockImplementationOnce(() => {
      throw new Error('synthetic-private-key /private/native/path')
    })
    const report = vi.fn()
    const operation = vi.fn(() =>
      renderPng(playingWidget(), options, { now: RENDER_TIME, report }),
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

  it('rejects unexpected raster dimensions', () => {
    vi.spyOn(Resvg.prototype, 'render').mockReturnValue({
      width: 1,
      height: 1,
      pixels: Buffer.alloc(4),
      asPng: () => signature,
    })
    expect(() =>
      renderPng(playingWidget(), options, dependencies()),
    ).toThrowError(expect.objectContaining({ code: 'INTERNAL_ERROR' }))
  })

  it('enforces the PNG byte limit rather than returning a fallback image', () => {
    vi.spyOn(Resvg.prototype, 'render').mockReturnValue({
      width: 1200,
      height: 1680,
      pixels: Buffer.alloc(0),
      asPng: () => Buffer.alloc(WIDGET_LIMITS.maxImageBytes + 1),
    })
    const report = vi.fn()
    expect(() =>
      renderPng(playingWidget(), options, { now: RENDER_TIME, report }),
    ).toThrowError(
      expect.objectContaining({ code: 'RENDER_LIMIT_EXCEEDED', status: 500 }),
    )
    expect(report.mock.calls).toEqual([[{ event: 'RENDER_FAILED' }]])
  })

  it('rasterises inline base64 Now Playing cover art without external resource resolution', () => {
    const rendered = vi.spyOn(Resvg.prototype, 'render')
    const resources = vi.spyOn(Resvg.prototype, 'imagesToResolve')
    const artworkDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const base = playingWidget(1)
    const variant = { ...options, count: 1 }
    renderPng(
      { ...base, nowPlaying: { ...base.nowPlaying } },
      variant,
      dependencies(),
    )
    const withoutCoverPixels = Buffer.from(
      rendered.mock.results[0]?.value.pixels ?? [],
    )

    const bytes = renderPng(
      { ...base, nowPlaying: { ...base.nowPlaying, artworkDataUrl } },
      variant,
      dependencies(),
    )
    expect(bytes.subarray(0, 8)).toEqual(signature)
    expect(resources).toHaveReturnedWith([])

    const withCoverResult = rendered.mock.results[1]?.value
    expect(withCoverResult).toBeDefined()
    // Cover art occupies logical (28..84, 84..140), which is (56..168, 168..280) at 2x zoom.
    const sampleX = 112
    const sampleY = 224
    const pixelOffset = (sampleY * withCoverResult.width + sampleX) * 4
    const withCoverRgba = Array.from(
      withCoverResult.pixels.subarray(pixelOffset, pixelOffset + 4),
    )
    const withoutCoverRgba = Array.from(
      withoutCoverPixels.subarray(pixelOffset, pixelOffset + 4),
    )
    expect(withCoverRgba[0]).toBeGreaterThan(100)
    expect(withCoverRgba[3]).toBe(255)
    expect(withCoverRgba).not.toEqual(withoutCoverRgba)
  })
})
