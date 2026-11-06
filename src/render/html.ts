import { type Reporter, reportDiagnostic } from '../service/runtime.js'
import { parseWidgetData } from '../shared/decode.js'
import {
  lastfmProfileUrl,
  safeArtworkDataUrl,
  safeLastfmUrl,
} from '../shared/links.js'
import { escapeHtml } from '../shared/markup.js'
import type { Track, WidgetData } from '../shared/model.js'
import type { WidgetOptions } from '../shared/options.js'
import { formatTrackMetadata, formatUtcTime } from '../shared/presentation.js'
import {
  prepareRender,
  type RenderDependencies,
  renderOperation,
} from './common.js'

export { escapeHtml } from '../shared/markup.js'

export interface EmbedDependencies extends RenderDependencies {
  readonly retryAfterSeconds?: number
}

function externalLink(text: string, url: string): string {
  const label = `${text} (opens in a new tab)`
  return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(label)}"><bdi>${escapeHtml(text)}</bdi></a>`
}

function trackTitle(track: Track, report: Reporter): string {
  const url = safeLastfmUrl(track.url)
  if (track.url !== null && url === null) {
    report({ event: 'RENDER_LINK_OMITTED' })
  }
  return url === null
    ? `<bdi>${escapeHtml(track.title)}</bdi>`
    : externalLink(track.title, url)
}

function trackText(track: Track, report: Reporter): string {
  return `<p class="track-title">${trackTitle(track, report)}</p><p class="track-metadata"><bdi>${escapeHtml(formatTrackMetadata(track))}</bdi></p>`
}

function currentTrackMarkup(
  track: Track | null,
  message: string,
  report: Reporter,
): string {
  if (track === null) {
    return `<div id="current-track"><p class="status-message">${escapeHtml(message)}</p></div>`
  }
  const rawArtwork = track.artworkDataUrl
  const artwork =
    rawArtwork === undefined || rawArtwork === null
      ? null
      : safeArtworkDataUrl(rawArtwork)
  if (rawArtwork !== undefined && rawArtwork !== null && artwork === null) {
    report({ event: 'RENDER_LINK_OMITTED' })
  }
  const cover =
    artwork === null
      ? ''
      : `<img id="current-cover" class="current-cover" src="${escapeHtml(artwork)}" alt="" width="40" height="40">`
  const classAttr = artwork === null ? '' : ' class="has-cover"'
  return `<div id="current-track"${classAttr}>${cover}${trackText(track, report)}</div>`
}

export function renderEmbedPage(
  data: WidgetData | null,
  options: WidgetOptions,
  dependencies: EmbedDependencies = {},
): string {
  const report = dependencies.report ?? reportDiagnostic
  return renderOperation(() => {
    const initial =
      data === null
        ? null
        : parseWidgetData(
            { ...data, profileUrl: lastfmProfileUrl(options.user) },
            options,
            () => report({ event: 'RENDER_LINK_OMITTED' }),
          )
    const now = dependencies.now ?? Date.now()
    const context = prepareRender(initial, options, now)
    const { display } = context
    const current = display.nowPlaying ?? display.lastSeenPlaying
    const heading = `${context.options.user} on Last.fm`
    const freshness = Object.entries({
      'data-fetched-at': display.fetchedAt,
      'data-fresh-until': display.freshUntil,
      'data-expires-at': display.expiresAt,
    })
      .flatMap(([name, value]) =>
        value === null ? [] : [` ${name}="${escapeHtml(value)}"`],
      )
      .join('')
    const history = display.recentTracks
      .map(
        (track) =>
          `<li class="track">${trackText(track, report)}<time class="completed-time" datetime="${escapeHtml(track.playedAt)}">${escapeHtml(formatUtcTime(track.playedAt))}</time></li>`,
      )
      .join('')
    const checked =
      display.fetchedAt === null
        ? 'No successful check available'
        : `Checked <time datetime="${escapeHtml(display.fetchedAt)}">${escapeHtml(formatUtcTime(display.fetchedAt))}</time>`
    const retry =
      dependencies.retryAfterSeconds === undefined
        ? ''
        : ` data-retry-at="${new Date(now + dependencies.retryAfterSeconds * 1000).toISOString()}"`
    return `<!doctype html>
<html lang="en-AU" data-theme="${context.options.theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(`${heading}: ${display.label}`)}</title>
<link rel="stylesheet" href="/widget.css">
<script type="module" src="/assets/browser/embed.js"></script>
</head>
<body>
<main id="lastfm-widget" class="widget" aria-labelledby="account-heading" data-user="${escapeHtml(context.options.user)}" data-count="${context.options.count}" data-theme="${context.options.theme}" data-width="${context.options.width}" data-state="${display.state}"${freshness}${retry}>
<header class="account-header">
<h1 id="account-heading">${externalLink(heading, context.profileUrl)}</h1>
<p class="account-caption">Listening activity</p>
</header>
<section class="current-status" aria-labelledby="current-heading">
<h2 id="current-heading">${escapeHtml(display.currentLabel)}</h2>
${currentTrackMarkup(current, display.message, report)}
</section>
<section class="recent-history" aria-labelledby="history-heading">
<h2 id="history-heading">Recent tracks</h2>
<div class="history-body">
${display.recentTracks.length === 0 ? `<p id="history-empty" class="history-empty">${escapeHtml(display.historyMessage)}</p>` : ''}
<ol id="recent-tracks" class="recent-tracks">${history}</ol>
</div>
</section>
<footer class="widget-footer">
<p>Data from ${externalLink('Last.fm', 'https://www.last.fm/')}</p>
<p id="fetch-time">${checked}</p>
<p id="widget-status" role="status" aria-live="polite" aria-atomic="true">${escapeHtml(display.warning ?? display.label)}</p>
</footer>
<template id="widget-data">${escapeHtml(JSON.stringify(display.state === 'unavailable' ? null : initial))}</template>
</main>
</body>
</html>`
  }, report)
}
