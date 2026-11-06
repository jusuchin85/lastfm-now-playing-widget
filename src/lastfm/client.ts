import { Buffer } from 'node:buffer'
import { LASTFM_REQUEST, SERVICE_LIMITS } from '../config.js'
import { ServiceError } from '../service/errors.js'
import {
  type Clock,
  type Reporter,
  reportDiagnostic,
  systemClock,
  withDeadline,
} from '../service/runtime.js'
import type { Snapshot } from '../shared/model.js'
import { InvalidRequestError, parseRecentOptions } from '../shared/options.js'
import { parseRetryAfter } from '../shared/retry.js'
import {
  deriveCachePolicy,
  extractCurrentArtworkUrl,
  normaliseRecentTracks,
} from './normalise.js'

const MAX_ARTWORK_BYTES = 16_384

function hasAnimatedPngChunk(bytes: Uint8Array): boolean {
  let offset = 8
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false)
    if (
      bytes[offset + 4] === 0x61 &&
      bytes[offset + 5] === 0x63 &&
      bytes[offset + 6] === 0x54 &&
      bytes[offset + 7] === 0x4c
    ) {
      return true
    }
    const nextOffset = offset + 12 + length
    if (nextOffset <= offset || nextOffset > bytes.byteLength) {
      break
    }
    offset = nextOffset
  }
  return false
}

function detectImageMimeType(bytes: Uint8Array): string | null {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return hasAnimatedPngChunk(bytes) ? null : 'image/png'
  }
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'image/jpeg'
  }
  return null
}

async function fetchArtworkDataUrl(
  artworkUrl: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
  report: Reporter,
): Promise<string | null> {
  try {
    const response = await fetcher(new URL(artworkUrl), {
      method: 'GET',
      redirect: 'manual',
      signal,
      cache: 'no-store',
      headers: { Accept: 'image/png,image/jpeg' },
    })
    if (!response.ok || response.body === null) {
      report({ event: 'LASTFM_ARTWORK_OMITTED' })
      return null
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        size += value.byteLength
        if (size > MAX_ARTWORK_BYTES) {
          await reader.cancel().catch(() => undefined)
          report({ event: 'LASTFM_ARTWORK_OMITTED' })
          return null
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    const mimeType = detectImageMimeType(bytes)
    if (mimeType === null) {
      report({ event: 'LASTFM_ARTWORK_OMITTED' })
      return null
    }
    return `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`
  } catch {
    report({ event: 'LASTFM_ARTWORK_OMITTED' })
    return null
  }
}

export interface LastfmClientOptions {
  readonly apiKey: string
  readonly fetch?: typeof fetch
  readonly clock?: Clock
  readonly report?: Reporter
}

export { parseRetryAfter } from '../shared/retry.js'

async function readJson(response: Response): Promise<unknown> {
  if (response.body === null) {
    throw new ServiceError('upstream_invalid')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      size += value.byteLength
      if (size > SERVICE_LIMITS.maxUpstreamBytes) {
        throw new ServiceError('upstream_invalid')
      }
      chunks.push(value)
    }
  } catch (error) {
    throw error instanceof ServiceError
      ? error
      : new ServiceError('upstream_transient')
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new ServiceError('upstream_invalid')
  }
}

function checkEnvelope(body: unknown, retryAfterMs: number | null): void {
  if (typeof body !== 'object' || body === null || !('error' in body)) {
    return
  }
  const code = body.error
  if (typeof code !== 'number' || !Number.isSafeInteger(code) || code < 0) {
    throw new ServiceError('upstream_invalid')
  }
  if (code === 29) {
    throw new ServiceError(
      'upstream_rate_limit',
      Math.max(SERVICE_LIMITS.rateLimitCooldownMs, retryAfterMs ?? 0),
      code,
    )
  }
  if (code === 11 || code === 16) {
    throw new ServiceError('upstream_transient', retryAfterMs, code)
  }
  if (code === 4 || code === 10 || code === 26) {
    throw new ServiceError('operator', null, code)
  }
  throw new ServiceError('upstream_invalid', null, code)
}

export async function fetchRecentTracks(
  user: string,
  options: LastfmClientOptions,
): Promise<Snapshot> {
  parseRecentOptions(`/?${new URLSearchParams({ user })}`)
  if (options.apiKey.trim() === '') {
    throw new ServiceError('operator')
  }
  const clock = options.clock ?? systemClock
  const report = options.report ?? reportDiagnostic
  const fetcher = options.fetch ?? globalThis.fetch
  const startedAt = clock.now()
  const url = new URL(LASTFM_REQUEST.url)
  url.search = new URLSearchParams({
    method: LASTFM_REQUEST.method,
    user,
    api_key: options.apiKey,
    format: LASTFM_REQUEST.format,
    extended: LASTFM_REQUEST.extended,
    page: LASTFM_REQUEST.page,
    limit: String(LASTFM_REQUEST.limit),
  }).toString()

  try {
    return await withDeadline(
      SERVICE_LIMITS.lastfmTimeoutMs,
      async (signal) => {
        let response: Response
        try {
          response = await fetcher(url, {
            method: 'GET',
            redirect: 'manual',
            signal,
            cache: 'no-store',
            headers: { Accept: 'application/json' },
          })
        } catch {
          throw new ServiceError('upstream_transient')
        }
        signal.throwIfAborted()
        const retryAfterMs = parseRetryAfter(
          response.headers.get('retry-after'),
          clock.now(),
        )
        if (response.status === 429) {
          throw new ServiceError(
            'upstream_rate_limit',
            Math.max(SERVICE_LIMITS.rateLimitCooldownMs, retryAfterMs ?? 0),
          )
        }
        if (response.status >= 500) {
          throw new ServiceError('upstream_transient', retryAfterMs)
        }
        if (response.status >= 300 && response.status < 400) {
          throw new ServiceError('upstream_invalid')
        }
        const body = await readJson(response)
        signal.throwIfAborted()
        checkEnvelope(body, retryAfterMs)
        if (!response.ok) {
          throw new ServiceError('upstream_invalid')
        }
        const fetchedAt = clock.now()
        const policy = deriveCachePolicy(
          response.headers,
          fetchedAt,
          startedAt,
          report,
        )
        let snapshot = normaliseRecentTracks(
          body,
          user,
          fetchedAt,
          policy,
          report,
        )
        if (snapshot.nowPlaying !== null) {
          const artworkUrl = extractCurrentArtworkUrl(body, report)
          if (artworkUrl !== null) {
            const artworkDataUrl = await fetchArtworkDataUrl(
              artworkUrl,
              fetcher,
              signal,
              report,
            )
            if (artworkDataUrl !== null) {
              const candidate: Snapshot = {
                ...snapshot,
                nowPlaying: { ...snapshot.nowPlaying, artworkDataUrl },
              }
              if (
                Buffer.byteLength(JSON.stringify(candidate), 'utf8') <=
                SERVICE_LIMITS.maxSnapshotBytes
              ) {
                snapshot = candidate
              } else {
                report({ event: 'LASTFM_ARTWORK_OMITTED' })
              }
            }
          }
        }
        report({ event: 'LASTFM_FETCHED', durationMs: fetchedAt - startedAt })
        return snapshot
      },
      () => new ServiceError('upstream_transient'),
    )
  } catch (error) {
    if (error instanceof InvalidRequestError) {
      throw error
    }
    const failure =
      error instanceof ServiceError ? error : new ServiceError('internal')
    report({
      event: 'LASTFM_FAILED',
      durationMs: clock.now() - startedAt,
      ...(failure.providerCode === null
        ? {}
        : { providerCode: failure.providerCode }),
    })
    throw failure
  }
}
