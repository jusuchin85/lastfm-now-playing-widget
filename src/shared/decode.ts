import { lastfmProfileUrl, safeArtworkDataUrl, safeLastfmUrl } from './links.js'
import type { PlayedTrack, Track, WidgetData } from './model.js'
import {
  parseRecentOptions,
  type RecentOptions,
  WIDGET_LIMITS,
} from './options.js'
import { formatUtcTime } from './presentation.js'

const encoder = new TextEncoder()

function invalid(): never {
  throw new TypeError('The widget response is invalid.')
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, required = false): string {
  if (
    typeof value !== 'string' ||
    !value.isWellFormed() ||
    (required && value.trim() === '') ||
    encoder.encode(value).byteLength > WIDGET_LIMITS.maxTrackFieldBytes
  ) {
    return invalid()
  }
  return value
}

function timestamp(value: unknown): string {
  const result = text(value, true)
  formatUtcTime(result)
  return result
}

export function parseWidgetData(
  value: unknown,
  requested: RecentOptions,
  linkOmitted: () => void = () =>
    console.warn('{"event":"WIDGET_LINK_OMITTED"}'),
): WidgetData {
  const options = parseRecentOptions(
    `/?${new URLSearchParams({ user: requested.user, count: String(requested.count) })}`,
  )
  if (
    !record(value) ||
    value.user !== options.user ||
    value.requestedCount !== options.count ||
    value.profileUrl !== lastfmProfileUrl(options.user) ||
    !Array.isArray(value.recentTracks) ||
    value.recentTracks.length > options.count ||
    encoder.encode(JSON.stringify(value)).byteLength >
      WIDGET_LIMITS.maxDataBytes
  ) {
    return invalid()
  }

  function track(raw: unknown): Track {
    if (!record(raw) || (raw.url !== null && typeof raw.url !== 'string')) {
      return invalid()
    }
    const link = raw.url === null ? null : text(raw.url)
    const url = safeLastfmUrl(link)
    if (link !== null && url === null) {
      linkOmitted()
    }
    const rawArtwork = raw.artworkDataUrl
    if (
      rawArtwork !== undefined &&
      rawArtwork !== null &&
      typeof rawArtwork !== 'string'
    ) {
      return invalid()
    }
    const artworkDataUrl =
      rawArtwork === undefined || rawArtwork === null
        ? null
        : safeArtworkDataUrl(rawArtwork)
    if (
      rawArtwork !== undefined &&
      rawArtwork !== null &&
      artworkDataUrl === null
    ) {
      linkOmitted()
    }
    return {
      title: text(raw.title, true),
      artist: text(raw.artist, true),
      album: text(raw.album),
      url,
      ...(artworkDataUrl === null ? {} : { artworkDataUrl }),
    }
  }

  const recentTracks: PlayedTrack[] = value.recentTracks.map((raw: unknown) => {
    if (!record(raw)) return invalid()
    return { ...track(raw), playedAt: timestamp(raw.playedAt) }
  })
  const details = {
    user: options.user,
    profileUrl: lastfmProfileUrl(options.user),
    requestedCount: options.count,
    recentTracks,
    fetchedAt: timestamp(value.fetchedAt),
    freshUntil: timestamp(value.freshUntil),
    expiresAt: timestamp(value.expiresAt),
    warning: value.warning === null ? null : text(value.warning),
  }
  const fetched = Date.parse(details.fetchedAt)
  const fresh = Date.parse(details.freshUntil)
  const expires = Date.parse(details.expiresAt)
  if (
    fresh <= fetched ||
    expires < fresh ||
    fresh - fetched > 30_000 ||
    expires - fetched > 300_000
  ) {
    return invalid()
  }
  if (value.state === 'playing' && value.lastSeenPlaying === null) {
    return {
      ...details,
      state: 'playing',
      nowPlaying: track(value.nowPlaying),
      lastSeenPlaying: null,
    }
  }
  if (value.state === 'stale' && value.nowPlaying === null) {
    return {
      ...details,
      state: 'stale',
      nowPlaying: null,
      lastSeenPlaying:
        value.lastSeenPlaying === null ? null : track(value.lastSeenPlaying),
    }
  }
  if (
    (value.state === 'idle' || value.state === 'empty') &&
    value.nowPlaying === null &&
    value.lastSeenPlaying === null &&
    (value.state === 'empty'
      ? recentTracks.length === 0
      : recentTracks.length > 0)
  ) {
    return {
      ...details,
      state: value.state,
      nowPlaying: null,
      lastSeenPlaying: null,
    }
  }
  return invalid()
}
