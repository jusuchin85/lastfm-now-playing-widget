import type { PlayedTrack, Track, WidgetData } from './model.js'
import { IMAGE_GEOMETRY, WIDGET_LIMITS, WIDGET_WIDTHS } from './options.js'

export const THEME_PALETTES = {
  dark: {
    background: '#0d1117',
    foreground: '#e6edf3',
    secondary: '#9da7b3',
    border: '#30363d',
    accent: '#58a6ff',
  },
  light: {
    background: '#ffffff',
    foreground: '#1f2328',
    secondary: '#59636e',
    border: '#d0d7de',
    accent: '#0969da',
  },
} as const

export const FONT_SIZES = {
  heading: 18,
  title: 16,
  metadata: 14,
  small: 12,
} as const

export const STATE_LABELS = {
  playing: 'Now playing',
  idle: 'Not playing',
  empty: 'No recent tracks',
  stale: 'Stale activity',
  unavailable: 'Listening data unavailable',
} as const

export type DisplayStateName = keyof typeof STATE_LABELS

export interface DisplayState {
  readonly state: DisplayStateName
  readonly label: string
  readonly currentLabel: string
  readonly message: string
  readonly historyMessage: string
  readonly nowPlaying: Track | null
  readonly lastSeenPlaying: Track | null
  readonly recentTracks: readonly PlayedTrack[]
  readonly fetchedAt: string | null
  readonly freshUntil: string | null
  readonly expiresAt: string | null
  readonly warning: string | null
}

export interface CardDimensions {
  readonly width: number
  readonly height: number
  readonly pixelWidth: number
  readonly pixelHeight: number
  readonly contentWidth: number
  readonly headerTop: number
  readonly currentTop: number
  readonly historyHeadingTop: number
  readonly historyTop: number
  readonly footerTop: number
}

function isoTimestamp(value: string): number {
  const milliseconds = Date.parse(value)
  if (
    !Number.isFinite(milliseconds) ||
    new Date(milliseconds).toISOString() !== value
  ) {
    throw new RangeError('A canonical ISO-8601 UTC timestamp is required.')
  }
  return milliseconds
}

export function formatUtcTime(value: string): string {
  isoTimestamp(value)
  return value.replace('T', ' ').replace(/(?:\.000)?Z$/u, ' UTC')
}

export function formatTrackMetadata(track: Track): string {
  return track.album === '' ? track.artist : `${track.artist} - ${track.album}`
}

export function deriveDisplayState(
  data: WidgetData | null,
  now = Date.now(),
): DisplayState {
  if (!Number.isFinite(now)) {
    throw new RangeError('A finite observation time is required.')
  }
  if (data !== null) {
    const fetchedAt = isoTimestamp(data.fetchedAt)
    const freshUntil = isoTimestamp(data.freshUntil)
    const expiresAt = isoTimestamp(data.expiresAt)
    if (freshUntil <= fetchedAt || expiresAt < freshUntil) {
      throw new RangeError('Listening-data deadlines are inconsistent.')
    }
  }
  const expired = data !== null && now >= isoTimestamp(data.expiresAt)
  if (data === null || expired) {
    const message = expired
      ? 'Saved listening data has expired.'
      : 'Listening data could not be loaded.'
    return {
      state: 'unavailable',
      label: STATE_LABELS.unavailable,
      currentLabel: STATE_LABELS.unavailable,
      message,
      historyMessage: 'Listening history is unavailable.',
      nowPlaying: null,
      lastSeenPlaying: null,
      recentTracks: [],
      fetchedAt: data?.fetchedAt ?? null,
      freshUntil: data?.freshUntil ?? null,
      expiresAt: data?.expiresAt ?? null,
      warning: message,
    }
  }

  const stale = data.state === 'stale' || now >= isoTimestamp(data.freshUntil)
  const state = stale ? 'stale' : data.state
  const lastSeenPlaying = stale
    ? (data.nowPlaying ?? data.lastSeenPlaying)
    : null
  return {
    state,
    label: STATE_LABELS[state],
    currentLabel:
      lastSeenPlaying === null ? STATE_LABELS[state] : 'Last seen playing',
    message: stale
      ? 'Current playback is unconfirmed.'
      : state === 'empty'
        ? 'No listening activity to show yet.'
        : 'Last.fm reports no current track.',
    historyMessage: 'No completed scrobbles to show.',
    nowPlaying: stale ? null : data.nowPlaying,
    lastSeenPlaying,
    recentTracks: data.recentTracks,
    fetchedAt: data.fetchedAt,
    freshUntil: data.freshUntil,
    expiresAt: data.expiresAt,
    warning: stale
      ? (data.warning ??
        'Saved listening data is stale; current playback is unconfirmed.')
      : null,
  }
}

export function getCardDimensions(
  count: number,
  width: number,
): CardDimensions {
  if (
    !Number.isInteger(count) ||
    count < WIDGET_LIMITS.minCount ||
    count > WIDGET_LIMITS.maxCount ||
    !WIDGET_WIDTHS.some((allowed) => allowed === width)
  ) {
    throw new RangeError(
      'Card dimensions require an allowed width and 1-20 history rows.',
    )
  }
  const geometry = IMAGE_GEOMETRY
  const headerTop = geometry.padding
  const currentTop = headerTop + geometry.headerHeight
  const historyHeadingTop = currentTop + geometry.currentTrackHeight
  const historyTop = historyHeadingTop + geometry.historyHeadingHeight
  const footerTop = historyTop + count * geometry.rowHeight
  const height = footerTop + geometry.footerHeight + geometry.padding
  return {
    width,
    height,
    pixelWidth: width * geometry.pngScale,
    pixelHeight: height * geometry.pngScale,
    contentWidth: width - 2 * geometry.padding,
    headerTop,
    currentTop,
    historyHeadingTop,
    historyTop,
    footerTop,
  }
}
