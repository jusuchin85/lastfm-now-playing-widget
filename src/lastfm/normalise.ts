import { Buffer } from 'node:buffer'
import { SERVICE_LIMITS } from '../config.js'
import { ServiceError } from '../service/errors.js'
import { type Reporter, reportDiagnostic } from '../service/runtime.js'
import {
  isDefaultLastfmArtworkUrl,
  safeArtworkDataUrl,
  safeLastfmImageUrl,
  safeLastfmUrl,
} from '../shared/links.js'
import type { PlayedTrack, Snapshot, Track } from '../shared/model.js'
import { parseRecentOptions, WIDGET_LIMITS } from '../shared/options.js'

export type CachePolicy = Pick<
  Snapshot,
  'cacheable' | 'freshUntil' | 'expiresAt'
>

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(): never {
  throw new ServiceError('upstream_invalid')
}

function text(value: unknown, required = false): string {
  if (
    typeof value !== 'string' ||
    (required && value.trim() === '') ||
    Buffer.byteLength(value, 'utf8') > SERVICE_LIMITS.maxTrackFieldBytes ||
    !value.isWellFormed()
  ) {
    return invalid()
  }
  return value
}

function parseTrack(raw: Record<string, unknown>, report: Reporter): Track {
  if (!record(raw.artist) || (raw.album !== undefined && !record(raw.album))) {
    return invalid()
  }
  if (typeof raw.url === 'string') {
    text(raw.url)
  }
  const url = safeLastfmUrl(raw.url)
  if (url === null) {
    report({ event: 'LASTFM_LINK_OMITTED' })
  } else {
    text(url)
  }
  return {
    title: text(raw.name, true),
    artist: text(raw.artist['#text'], true),
    album: raw.album === undefined ? '' : text(raw.album['#text']),
    url,
  }
}

function parsePlayedAt(value: unknown): string {
  if (typeof value === 'string') {
    text(value)
  }
  if (
    (typeof value !== 'string' || !/^-?[0-9]+$/u.test(value)) &&
    typeof value !== 'number'
  ) {
    return invalid()
  }
  const seconds = Number(value)
  const milliseconds = seconds * 1000
  if (
    !Number.isSafeInteger(seconds) ||
    !Number.isSafeInteger(milliseconds) ||
    !Number.isFinite(new Date(milliseconds).getTime())
  ) {
    return invalid()
  }
  return new Date(milliseconds).toISOString()
}

function seconds(value: string): number | null {
  const unquoted =
    value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value
  if (!/^[0-9]+$/u.test(unquoted)) {
    return null
  }
  const number = Number(unquoted)
  return Number.isSafeInteger(number) && Number.isSafeInteger(number * 1000)
    ? number * 1000
    : null
}

export function deriveCachePolicy(
  headers: Headers,
  fetchedAt: number,
  startedAt = fetchedAt,
  report: Reporter = reportDiagnostic,
): CachePolicy {
  const uncached: CachePolicy = {
    cacheable: false,
    freshUntil: new Date(fetchedAt + SERVICE_LIMITS.freshMs).toISOString(),
    expiresAt: new Date(fetchedAt + SERVICE_LIMITS.freshMs).toISOString(),
  }
  const malformed = (): CachePolicy => {
    report({ event: 'LASTFM_CACHE_POLICY_INVALID' })
    return uncached
  }
  const directives = (headers.get('cache-control') ?? '')
    .split(',')
    .map((part) => {
      const separator = part.indexOf('=')
      return {
        name: (separator < 0 ? part : part.slice(0, separator))
          .trim()
          .toLowerCase(),
        value: separator < 0 ? '' : part.slice(separator + 1).trim(),
      }
    })
  if (
    directives.some(({ name }) =>
      ['no-store', 'no-cache', 'private'].includes(name),
    )
  ) {
    return uncached
  }

  const dateHeader = headers.get('date')
  const originDate = dateHeader === null ? fetchedAt : Date.parse(dateHeader)
  const ageHeader = headers.get('age')
  const age = ageHeader === null ? 0 : seconds(ageHeader)
  if (!Number.isFinite(originDate) || age === null) {
    return malformed()
  }
  const currentAge = Math.max(
    0,
    fetchedAt - originDate,
    age + Math.max(0, fetchedAt - startedAt),
  )
  const lifetimes: number[] = []
  for (const directive of directives) {
    if (directive.name === 'max-age' || directive.name === 's-maxage') {
      const lifetime = seconds(directive.value)
      if (lifetime === null) {
        return malformed()
      }
      lifetimes.push(lifetime)
    }
  }
  const expiresHeader = headers.get('expires')
  if (expiresHeader !== null) {
    const expires = Date.parse(expiresHeader)
    if (!Number.isFinite(expires)) {
      return malformed()
    }
    lifetimes.push(Math.max(0, expires - originDate))
  }
  const advertised = lifetimes.length === 0 ? Infinity : Math.min(...lifetimes)
  const remaining = advertised - currentAge
  const freshMs = Math.min(SERVICE_LIMITS.freshMs, remaining)
  if (freshMs <= 0) {
    return uncached
  }
  const mustRevalidate = directives.some(
    ({ name }) => name === 'must-revalidate' || name === 'proxy-revalidate',
  )
  const retainedMs = mustRevalidate
    ? freshMs
    : Math.min(SERVICE_LIMITS.retentionMs, remaining)
  return {
    cacheable: true,
    freshUntil: new Date(fetchedAt + freshMs).toISOString(),
    expiresAt: new Date(fetchedAt + retainedMs).toISOString(),
  }
}

export function normaliseRecentTracks(
  input: unknown,
  user: string,
  fetchedAt: number,
  policy: CachePolicy = deriveCachePolicy(new Headers(), fetchedAt),
  report: Reporter = reportDiagnostic,
): Snapshot {
  parseRecentOptions(`/?${new URLSearchParams({ user })}`)
  if (!record(input) || !record(input.recenttracks)) {
    return invalid()
  }
  const raw = input.recenttracks.track
  const records = Array.isArray(raw) ? raw : [raw]
  let nowPlaying: Track | null = null
  let currentCount = 0
  const recentTracks: PlayedTrack[] = []
  for (const entry of records) {
    if (!record(entry)) {
      return invalid()
    }
    const track = parseTrack(entry, report)
    const current =
      record(entry['@attr']) &&
      (entry['@attr'].nowplaying === 'true' ||
        entry['@attr'].nowplaying === true)
    if (current) {
      currentCount++
      nowPlaying ??= track
    } else {
      if (!record(entry.date)) {
        return invalid()
      }
      const playedAt = parsePlayedAt(entry.date.uts)
      if (recentTracks.length < WIDGET_LIMITS.maxCount) {
        recentTracks.push({ ...track, playedAt })
      }
    }
  }
  if (currentCount > 1) {
    report({ event: 'LASTFM_MULTIPLE_CURRENT', count: currentCount })
  }
  const snapshot: Snapshot = {
    user,
    nowPlaying,
    recentTracks,
    fetchedAt: new Date(fetchedAt).toISOString(),
    ...policy,
  }
  if (
    Buffer.byteLength(JSON.stringify(snapshot), 'utf8') >
    SERVICE_LIMITS.maxSnapshotBytes
  ) {
    return invalid()
  }
  return snapshot
}

export function extractCurrentArtworkUrl(
  input: unknown,
  report: Reporter = reportDiagnostic,
): string | null {
  if (!record(input) || !record(input.recenttracks)) {
    return null
  }
  const raw = input.recenttracks.track
  const records = Array.isArray(raw) ? raw : [raw]
  const currentEntry = records.find(
    (entry): entry is Record<string, unknown> =>
      record(entry) &&
      record(entry['@attr']) &&
      (entry['@attr'].nowplaying === 'true' ||
        entry['@attr'].nowplaying === true),
  )
  if (currentEntry === undefined || !Array.isArray(currentEntry.image)) {
    return null
  }
  const bySize = new Map<string, string>()
  let fallback: string | null = null
  for (const item of currentEntry.image) {
    if (!record(item) || typeof item['#text'] !== 'string') {
      continue
    }
    const candidate = item['#text'].trim()
    if (candidate === '' || isDefaultLastfmArtworkUrl(candidate)) {
      continue
    }
    if (typeof item.size === 'string' && item.size !== '') {
      bySize.set(item.size, candidate)
    }
    fallback ??= candidate
  }
  const chosen =
    bySize.get('medium') ??
    bySize.get('large') ??
    bySize.get('small') ??
    fallback ??
    null
  if (chosen === null) {
    return null
  }
  if (Buffer.byteLength(chosen, 'utf8') > SERVICE_LIMITS.maxTrackFieldBytes) {
    report({ event: 'LASTFM_ARTWORK_OMITTED' })
    return null
  }
  const safe = safeLastfmImageUrl(chosen)
  if (safe === null) {
    report({ event: 'LASTFM_ARTWORK_OMITTED' })
    return null
  }
  return safe
}

function isoTime(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString() === value
}

function storedTrack(value: unknown): value is Track {
  if (!record(value)) {
    return false
  }
  text(value.title, true)
  text(value.artist, true)
  text(value.album)
  if (typeof value.url === 'string') {
    text(value.url)
  }
  if (
    value.artworkDataUrl !== undefined &&
    value.artworkDataUrl !== null &&
    safeArtworkDataUrl(value.artworkDataUrl) !== value.artworkDataUrl
  ) {
    return false
  }
  return (
    value.url === null ||
    (typeof value.url === 'string' && safeLastfmUrl(value.url) === value.url)
  )
}

function storedPlayedTrack(value: unknown): value is PlayedTrack {
  return record(value) && storedTrack(value) && isoTime(value.playedAt)
}

function trackFields(track: Track): Track {
  const artworkDataUrl =
    track.artworkDataUrl === undefined || track.artworkDataUrl === null
      ? null
      : safeArtworkDataUrl(track.artworkDataUrl)
  return {
    title: track.title,
    artist: track.artist,
    album: track.album,
    url: track.url,
    ...(artworkDataUrl === null ? {} : { artworkDataUrl }),
  }
}

/** Redis is a data boundary too; never trust a generic SDK cast as runtime validation. */
export function parseStoredSnapshot(serialised: string): Snapshot {
  if (Buffer.byteLength(serialised, 'utf8') > SERVICE_LIMITS.maxSnapshotBytes) {
    return invalid()
  }
  const value: unknown = JSON.parse(serialised)
  if (
    !record(value) ||
    typeof value.user !== 'string' ||
    (value.nowPlaying !== null && !storedTrack(value.nowPlaying)) ||
    !Array.isArray(value.recentTracks) ||
    value.recentTracks.length > WIDGET_LIMITS.maxCount ||
    !value.recentTracks.every(storedPlayedTrack) ||
    !isoTime(value.fetchedAt) ||
    !isoTime(value.freshUntil) ||
    !isoTime(value.expiresAt) ||
    value.cacheable !== true
  ) {
    return invalid()
  }
  parseRecentOptions(`/?${new URLSearchParams({ user: value.user })}`)
  const fetchedAt = Date.parse(value.fetchedAt)
  if (
    Date.parse(value.freshUntil) <= fetchedAt ||
    Date.parse(value.expiresAt) < Date.parse(value.freshUntil) ||
    Date.parse(value.freshUntil) - fetchedAt > SERVICE_LIMITS.freshMs ||
    Date.parse(value.expiresAt) - fetchedAt > SERVICE_LIMITS.retentionMs
  ) {
    return invalid()
  }
  return {
    user: value.user,
    nowPlaying:
      value.nowPlaying === null ? null : trackFields(value.nowPlaying),
    recentTracks: value.recentTracks.map((track) => ({
      ...trackFields(track),
      playedAt: track.playedAt,
    })),
    fetchedAt: value.fetchedAt,
    freshUntil: value.freshUntil,
    expiresAt: value.expiresAt,
    cacheable: true,
  }
}
