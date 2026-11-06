import { type Reporter, reportDiagnostic } from '../service/runtime.js'
import { safeArtworkDataUrl } from '../shared/links.js'
import type { WidgetData } from '../shared/model.js'
import { IMAGE_GEOMETRY, type WidgetOptions } from '../shared/options.js'
import {
  FONT_SIZES,
  formatTrackMetadata,
  formatUtcTime,
} from '../shared/presentation.js'
import {
  assertImageSize,
  assertRenderableText,
  prepareRender,
  type RenderDependencies,
  renderOperation,
} from './common.js'
import { fitText, loadFont, textToPaths } from './text.js'

export function escapeXml(value: string): string {
  assertRenderableText(value)
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replaceAll('\r', '&#13;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\t', '&#9;')
}

function buildSvg(
  data: WidgetData | null,
  options: WidgetOptions,
  now: number,
  report: Reporter,
): string {
  const context = prepareRender(data, options, now)
  const { display, dimensions, palette } = context
  const current = display.nowPlaying ?? display.lastSeenPlaying
  const checked =
    display.fetchedAt === null
      ? 'No successful check available'
      : `Checked ${formatUtcTime(display.fetchedAt)}`
  const title = `${context.options.user} on Last.fm: ${display.label}`
  const description = [
    title,
    current === null
      ? display.message
      : `${display.currentLabel}: ${current.title}; ${formatTrackMetadata(current)}`,
    'Recent tracks:',
    ...display.recentTracks.map(
      (track, index) =>
        `${index + 1}. ${track.title}; ${formatTrackMetadata(track)}; ${formatUtcTime(track.playedAt)}`,
    ),
    display.recentTracks.length === 0 ? display.historyMessage : '',
    display.warning ?? '',
    'Data from Last.fm.',
    checked,
  ]
    .filter((line) => line !== '')
    .join('\n')
  const accessible = `<title id="widget-title">${escapeXml(title)}</title><desc id="widget-description">${escapeXml(description)}</desc>`
  const font = loadFont()
  const definitions = new Map<number, string>()
  const left = IMAGE_GEOMETRY.padding
  const contentWidth = dimensions.contentWidth
  const rawArtwork = current?.artworkDataUrl
  const artwork =
    rawArtwork === undefined || rawArtwork === null
      ? null
      : safeArtworkDataUrl(rawArtwork)
  if (rawArtwork !== undefined && rawArtwork !== null && artwork === null) {
    report({ event: 'RENDER_LINK_OMITTED' })
  }
  const currentTextLeft = artwork === null ? left + 12 : left + 80
  const currentTextWidth =
    artwork === null ? contentWidth - 24 : contentWidth - 92

  function line(
    text: string,
    x: number,
    baseline: number,
    size: number,
    colour: string,
    width: number,
  ) {
    const fitted = fitText(text, width, size, font, report)
    return `<g fill="${colour}">${textToPaths(fitted, x, baseline, definitions)}</g>`
  }

  const parts = [
    `<rect x="0.5" y="0.5" width="${dimensions.width - 1}" height="${dimensions.height - 1}" rx="12" fill="${palette.background}" stroke="${palette.border}"/>`,
    line(
      `${context.options.user} on Last.fm`,
      left,
      dimensions.headerTop + 23,
      FONT_SIZES.heading,
      palette.foreground,
      contentWidth,
    ),
    line(
      'Listening activity',
      left,
      dimensions.headerTop + 44,
      FONT_SIZES.small,
      palette.secondary,
      contentWidth,
    ),
    `<g id="current-status"><rect x="${left}" y="${dimensions.currentTop}" width="${contentWidth}" height="${IMAGE_GEOMETRY.currentTrackHeight}" rx="8" fill="${palette.background}" stroke="${palette.border}"/>`,
    ...(artwork === null
      ? []
      : [
          `<image id="current-cover" x="${left + 12}" y="${dimensions.currentTop + 12}" width="56" height="56" preserveAspectRatio="xMidYMid slice" clip-path="url(#current-cover-clip)" href="${escapeXml(artwork)}"/>`,
          `<rect x="${left + 12}" y="${dimensions.currentTop + 12}" width="56" height="56" rx="6" fill="none" stroke="${palette.border}"/>`,
        ]),
    line(
      display.currentLabel,
      currentTextLeft,
      dimensions.currentTop + 19,
      FONT_SIZES.metadata,
      palette.accent,
      currentTextWidth,
    ),
  ]
  if (current === null) {
    parts.push(
      line(
        display.message,
        currentTextLeft,
        dimensions.currentTop + 45,
        FONT_SIZES.metadata,
        palette.secondary,
        currentTextWidth,
      ),
    )
  } else {
    parts.push(
      line(
        current.title,
        currentTextLeft,
        dimensions.currentTop + 42,
        FONT_SIZES.title,
        palette.foreground,
        currentTextWidth,
      ),
      line(
        formatTrackMetadata(current),
        currentTextLeft,
        dimensions.currentTop + 64,
        FONT_SIZES.metadata,
        palette.secondary,
        currentTextWidth,
      ),
    )
  }
  parts.push(
    '</g>',
    line(
      'Recent tracks',
      left,
      dimensions.historyHeadingTop + 18,
      FONT_SIZES.heading,
      palette.foreground,
      contentWidth,
    ),
    '<g id="recent-tracks">',
  )
  for (const [index, track] of display.recentTracks.entries()) {
    const top = dimensions.historyTop + index * IMAGE_GEOMETRY.rowHeight
    parts.push(
      `<g data-row="${index + 1}">`,
      line(
        `${index + 1}.`,
        left,
        top + 18,
        FONT_SIZES.small,
        palette.secondary,
        24,
      ),
      line(
        track.title,
        left + 28,
        top + 18,
        FONT_SIZES.title,
        palette.foreground,
        contentWidth - 28,
      ),
      line(
        formatTrackMetadata(track),
        left + 28,
        top + 36,
        FONT_SIZES.metadata,
        palette.secondary,
        contentWidth - 28,
      ),
      line(
        formatUtcTime(track.playedAt),
        left + 28,
        top + 52,
        FONT_SIZES.small,
        palette.secondary,
        contentWidth - 28,
      ),
      `<path d="M${left} ${top + IMAGE_GEOMETRY.rowHeight}H${dimensions.width - left}" stroke="${palette.border}"/>`,
      '</g>',
    )
  }
  if (display.recentTracks.length === 0) {
    parts.push(
      line(
        display.historyMessage,
        left,
        dimensions.historyTop + 22,
        FONT_SIZES.metadata,
        palette.secondary,
        contentWidth,
      ),
    )
  }
  parts.push(
    '</g>',
    line(
      'Data from Last.fm',
      left,
      dimensions.footerTop + 20,
      FONT_SIZES.small,
      palette.secondary,
      contentWidth,
    ),
    line(
      checked,
      left,
      dimensions.footerTop + 39,
      FONT_SIZES.small,
      palette.secondary,
      contentWidth,
    ),
  )
  const clipDef =
    artwork === null
      ? ''
      : `<clipPath id="current-cover-clip"><rect x="${left + 12}" y="${dimensions.currentTop + 12}" width="56" height="56" rx="6"/></clipPath>`
  const defs =
    clipDef +
    Array.from(
      definitions,
      ([id, path]) => `<path id="glyph-${id}" d="${escapeXml(path)}"/>`,
    ).join('')
  const observation =
    display.fetchedAt === null
      ? ''
      : ` data-fetched-at="${escapeXml(display.fetchedAt)}"`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${dimensions.width}" height="${dimensions.height}" viewBox="0 0 ${dimensions.width} ${dimensions.height}" role="img" aria-labelledby="widget-title widget-description" data-state="${display.state}"${observation}>${accessible}<defs>${defs}</defs><g aria-hidden="true">${parts.join('')}</g></svg>`
  assertImageSize(svg)
  return svg
}

export function renderSvg(
  data: WidgetData | null,
  options: WidgetOptions,
  dependencies: RenderDependencies = {},
): string {
  const report = dependencies.report ?? reportDiagnostic
  return renderOperation(
    () => buildSvg(data, options, dependencies.now ?? Date.now(), report),
    report,
  )
}
