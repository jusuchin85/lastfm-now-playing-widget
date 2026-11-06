import { readFileSync } from 'node:fs'
import { create, type Font, type GlyphRun } from 'fontkit'
import { type Reporter, reportDiagnostic } from '../service/runtime.js'
import { assertRenderableText } from './common.js'

let cachedFont: Font | undefined
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' })

export interface FittedText {
  readonly text: string
  readonly truncated: boolean
  readonly width: number
  readonly scale: number
  readonly originOffset: number
  readonly run: GlyphRun
}

export function loadFont(): Font {
  if (cachedFont === undefined) {
    const loaded = create(
      readFileSync(
        new URL(
          '../../assets/fonts/NotoSansCJKjp-Regular.otf',
          import.meta.url,
        ),
      ),
    )
    if ('fonts' in loaded) {
      throw new Error('The widget requires its pinned, single-face font.')
    }
    cachedFont = loaded
  }
  return cachedFont
}

export function fitText(
  value: string,
  maxWidth: number,
  fontSize: number,
  font: Font = loadFont(),
  report: Reporter = reportDiagnostic,
): FittedText {
  assertRenderableText(value)
  if (
    !Number.isFinite(maxWidth) ||
    maxWidth < 0 ||
    !Number.isFinite(fontSize) ||
    fontSize <= 0 ||
    !Number.isFinite(font.unitsPerEm) ||
    font.unitsPerEm <= 0
  ) {
    throw new RangeError('Text layout requires finite, positive font metrics.')
  }
  const scale = fontSize / font.unitsPerEm
  let missing = 0
  const segments = Array.from(
    graphemes.segment(value.normalize('NFC').replace(/\s/gu, ' ')),
    ({ segment }) => {
      const supported = Array.from(segment).every((character) => {
        const point = character.codePointAt(0)
        return point !== undefined && font.hasGlyphForCodePoint(point)
      })
      if (supported) {
        return segment
      }
      missing++
      return '?'
    },
  )
  if (missing > 0) {
    report({ event: 'RENDER_GLYPH_UNSUPPORTED', count: missing })
  }

  function measure(text: string, truncated: boolean): FittedText {
    const run = font.layout(text)
    if (
      !Number.isFinite(run.advanceWidth) ||
      run.glyphs.some((glyph) => glyph.id === 0)
    ) {
      throw new Error('The pinned font could not lay out the display text.')
    }
    const bounds = run.bbox
    const left = Number.isFinite(bounds.minX) ? Math.min(0, bounds.minX) : 0
    const right = Math.max(
      run.advanceWidth,
      Number.isFinite(bounds.maxX) ? bounds.maxX : 0,
    )
    return {
      text,
      truncated,
      width: (right - left) * scale,
      scale,
      originOffset: -left,
      run,
    }
  }

  const complete = measure(segments.join(''), false)
  if (complete.width <= maxWidth) {
    return complete
  }
  let best = measure('...', true)
  if (best.width > maxWidth) {
    throw new RangeError('The text area cannot fit a truncation marker.')
  }
  let low = 0
  let high = segments.length
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const candidate = measure(`${segments.slice(0, middle).join('')}...`, true)
    if (candidate.width <= maxWidth) {
      best = candidate
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return best
}

function coordinate(value: number): string {
  if (!Number.isFinite(value)) {
    throw new RangeError('Glyph positioning produced an invalid coordinate.')
  }
  return String(Number(value.toFixed(4)))
}

export function textToPaths(
  fitted: FittedText,
  x: number,
  baseline: number,
  definitions: Map<number, string>,
): string {
  const { run, scale, originOffset } = fitted
  if (run.glyphs.length !== run.positions.length) {
    throw new Error('Glyph positions do not match the shaped text.')
  }
  let penX = 0
  let penY = 0
  const uses: string[] = []
  for (const [index, glyph] of run.glyphs.entries()) {
    const position = run.positions[index]
    if (
      position === undefined ||
      !Number.isSafeInteger(glyph.id) ||
      glyph.id <= 0
    ) {
      throw new Error('The shaped text contains an invalid glyph.')
    }
    let path = definitions.get(glyph.id)
    if (path === undefined) {
      path = glyph.path.toSVG()
      definitions.set(glyph.id, path)
    }
    if (path !== '') {
      const atX = coordinate(
        x + (originOffset + penX + position.xOffset) * scale,
      )
      const atY = coordinate(baseline - (penY + position.yOffset) * scale)
      uses.push(
        `<use href="#glyph-${glyph.id}" transform="translate(${atX} ${atY}) scale(${coordinate(scale)} ${coordinate(-scale)})"/>`,
      )
    }
    penX += position.xAdvance
    penY += position.yAdvance
  }
  return uses.join('')
}
