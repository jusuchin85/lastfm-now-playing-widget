import { afterEach, describe, expect, it, vi } from 'vitest'
import { SERVICE_LIMITS } from '../../src/config.js'
import { fetchRecentTracks, parseRetryAfter } from '../../src/lastfm/client.js'
import {
  deriveCachePolicy,
  extractCurrentArtworkUrl,
  normaliseRecentTracks,
  parseStoredSnapshot,
} from '../../src/lastfm/normalise.js'
import { ServiceError } from '../../src/service/errors.js'
import type { Reporter } from '../../src/service/runtime.js'
import { getLastfmFixture } from '../fixtures/lastfm.js'
import { FakeClock, FIXED_TIME } from '../helpers/fake-clock.js'

afterEach(() => vi.useRealTimers())
const now = Date.parse(FIXED_TIME)

function track(overrides: Record<string, unknown> = {}) {
  return { ...getLastfmFixture('singleton').recenttracks.track, ...overrides }
}

function oneTrack(overrides: Record<string, unknown> = {}) {
  return { recenttracks: { track: track(overrides) } }
}

describe('Last.fm normalisation', () => {
  it('separates the provider-marked current record from twenty completed plays', () => {
    const result = normaliseRecentTracks(
      getLastfmFixture('playing'),
      'Demo',
      now,
    )
    expect(result.user).toBe('Demo')
    expect(result.nowPlaying?.title).toBe('Synthetic Current Signal')
    expect(result.recentTracks).toHaveLength(20)
    expect(result.recentTracks[0]).toMatchObject({
      title: 'Synthetic Signal 1',
      playedAt: '2026-09-30T23:56:00.000Z',
    })
    expect(result).toMatchObject({
      fetchedAt: FIXED_TIME,
      freshUntil: '2026-10-01T00:00:30.000Z',
      expiresAt: '2026-10-01T00:05:00.000Z',
      cacheable: true,
    })
  })

  it.each(['idle', 'empty', 'singleton'] as const)(
    'does not promote a completed record in the %s response',
    (name) => {
      const result = normaliseRecentTracks(getLastfmFixture(name), 'demo', now)
      expect(result.nowPlaying).toBeNull()
      expect(result.recentTracks).toHaveLength(
        name === 'idle' ? 20 : name === 'empty' ? 0 : 1,
      )
    },
  )

  it('preserves order and duplicate completed plays', () => {
    const result = normaliseRecentTracks(
      getLastfmFixture('duplicatePlays'),
      'demo',
      now,
    )
    expect(result.recentTracks).toHaveLength(2)
    expect(result.recentTracks[0]?.title).toBe(result.recentTracks[1]?.title)
    expect(result.recentTracks.map((item) => item.playedAt)).toEqual([
      '2026-09-30T23:56:00.000Z',
      '2026-09-30T23:52:00.000Z',
    ])
  })

  it('removes all current markers and emits a metadata-free anomaly', () => {
    const report = vi.fn<Reporter>()
    const result = normaliseRecentTracks(
      getLastfmFixture('multipleCurrent'),
      'demo',
      now,
      undefined,
      report,
    )
    expect(result.nowPlaying?.title).toBe('Synthetic Current Signal')
    expect(result.recentTracks).toHaveLength(20)
    expect(report).toHaveBeenCalledExactlyOnceWith({
      event: 'LASTFM_MULTIPLE_CURRENT',
      count: 2,
    })
  })

  it('accepts absent albums and numeric, representable Unix timestamps', () => {
    const result = normaliseRecentTracks(
      oneTrack({
        album: undefined,
        date: { uts: 0 },
      }),
      'demo',
      now,
    )
    expect(result.recentTracks[0]).toMatchObject({
      album: '',
      playedAt: '1970-01-01T00:00:00.000Z',
    })
  })

  it.each([
    null,
    [],
    {},
    { recenttracks: null },
    { recenttracks: {} },
    { recenttracks: { track: null } },
    { recenttracks: { track: [null] } },
    oneTrack({ name: undefined }),
    oneTrack({ name: 42 }),
    oneTrack({ name: '' }),
    oneTrack({ artist: null }),
    oneTrack({ artist: { '#text': ' ' } }),
    oneTrack({ album: null }),
    oneTrack({ album: {} }),
    oneTrack({ date: undefined }),
    oneTrack({ date: { uts: '1.5' } }),
    oneTrack({ date: { uts: '1e9' } }),
    oneTrack({ date: { uts: true } }),
    oneTrack({ date: { uts: 'not-a-date' } }),
    oneTrack({ date: { uts: '99999999999999999' } }),
    oneTrack({ date: { uts: '1\n' } }),
    oneTrack({ date: { uts: '0'.repeat(4097) } }),
    oneTrack({ name: 'x'.repeat(4097) }),
    oneTrack({ artist: { '#text': '\u65e5'.repeat(1366) } }),
    oneTrack({ album: { '#text': 'x'.repeat(4097) } }),
    oneTrack({ url: `https://www.last.fm/${'x'.repeat(4096)}` }),
    oneTrack({ url: `https://www.last.fm/${'\u65e5'.repeat(500)}` }),
    oneTrack({ name: '\ud800' }),
  ])(
    'rejects malformed required data rather than dropping a record (%#)',
    (input) => {
      expect(() =>
        normaliseRecentTracks(input, 'demo', now, undefined, vi.fn()),
      ).toThrowError(
        expect.objectContaining({ kind: 'upstream_invalid', status: 502 }),
      )
    },
  )

  it('validates records beyond the retained twenty rather than silently dropping malformed data', () => {
    const input = {
      recenttracks: {
        track: [
          ...getLastfmFixture('idle').recenttracks.track,
          track({ name: 42 }),
        ],
      },
    }
    expect(() => normaliseRecentTracks(input, 'demo', now)).toThrow(
      ServiceError,
    )
  })

  it('accepts bounded long/Unicode text, but rejects an oversized total snapshot', () => {
    expect(
      normaliseRecentTracks(getLastfmFixture('longText'), 'demo', now)
        .recentTracks[0]?.title,
    ).toHaveLength(4096)
    expect(
      normaliseRecentTracks(getLastfmFixture('unicode'), 'demo', now)
        .recentTracks[0]?.title,
    ).toContain('e\u0301')
    expect(() =>
      normaliseRecentTracks(
        {
          recenttracks: {
            track: Array.from({ length: 20 }, () =>
              track({ name: 'x'.repeat(4096) }),
            ),
          },
        },
        'demo',
        now,
      ),
    ).toThrowError(expect.objectContaining({ kind: 'upstream_invalid' }))
  })

  it.each([
    undefined,
    '',
    null,
    42,
    'javascript:alert(1)',
    'http://last.fm/path',
    'https://last.fm.evil.example/path',
    'https://other.example/path',
    'https://user:synthetic@last.fm/path',
    'https://@last.fm/path',
    'https://last.fm:444/path',
    '//last.fm/path',
    ' https://last.fm/path',
    'https://last.fm\\@other.example/path',
  ])(
    'omits unsafe links without fetching or logging their values (%#)',
    (url) => {
      const report = vi.fn<Reporter>()
      const result = normaliseRecentTracks(
        oneTrack({ url }),
        'demo',
        now,
        undefined,
        report,
      )
      expect(result.recentTracks[0]?.url).toBeNull()
      expect(report).toHaveBeenCalledExactlyOnceWith({
        event: 'LASTFM_LINK_OMITTED',
      })
      expect(fetch).not.toHaveBeenCalled()
    },
  )

  it.each(['https://last.fm/path', 'HTTPS://WWW.LAST.FM:443/path'])(
    'accepts a safe Last.fm link %s',
    (url) => {
      expect(
        normaliseRecentTracks(oneTrack({ url }), 'demo', now).recentTracks[0]
          ?.url,
      ).toBe(new URL(url).href)
    },
  )
})

describe('upstream cache policy', () => {
  function policy(headers: Record<string, string> = {}, startedAt = now) {
    return deriveCachePolicy(new Headers(headers), now, startedAt, vi.fn())
  }

  it('defaults to 30-second freshness and five-minute retention', () => {
    expect(policy()).toEqual({
      cacheable: true,
      freshUntil: '2026-10-01T00:00:30.000Z',
      expiresAt: '2026-10-01T00:05:00.000Z',
    })
  })

  it.each([
    'no-store',
    'no-cache',
    'private',
    'private="Set-Cookie"',
    'no-cache="one,two"',
    'public, NO-STORE',
    'max-age=0',
    'max-age=-1',
    'max-age=invalid',
    'max-age=',
    'max-age=30, max-age=0',
    'max-age=30, s-maxage=0',
  ])(
    'serves a display-only observation for %s without retaining it',
    (directive) => {
      expect(policy({ 'cache-control': directive })).toEqual({
        cacheable: false,
        freshUntil: '2026-10-01T00:00:30.000Z',
        expiresAt: '2026-10-01T00:00:30.000Z',
      })
    },
  )

  it('subtracts Age before capping freshness, and retains no longer than the advertised lifetime', () => {
    expect(policy({ 'cache-control': 'max-age=60', age: '40' })).toEqual({
      cacheable: true,
      freshUntil: '2026-10-01T00:00:20.000Z',
      expiresAt: '2026-10-01T00:00:20.000Z',
    })
    expect(policy({ 'cache-control': 'max-age="60"' })).toEqual({
      cacheable: true,
      freshUntil: '2026-10-01T00:00:30.000Z',
      expiresAt: '2026-10-01T00:01:00.000Z',
    })
    expect(
      policy({ 'cache-control': 'max-age=1000', age: '900' }).expiresAt,
    ).toBe('2026-10-01T00:01:40.000Z')
  })

  it('honours apparent age, response delay, Expires and shared-cache directives', () => {
    expect(
      policy({
        'cache-control': 'max-age=60, s-maxage=40',
        date: new Date(now - 30_000).toUTCString(),
      }).freshUntil,
    ).toBe('2026-10-01T00:00:10.000Z')
    expect(
      policy({
        date: new Date(now - 20_000).toUTCString(),
        expires: new Date(now + 5000).toUTCString(),
      }).expiresAt,
    ).toBe('2026-10-01T00:00:05.000Z')
    expect(
      policy({ 'cache-control': 'max-age=20', age: '10' }, now - 4000)
        .freshUntil,
    ).toBe('2026-10-01T00:00:06.000Z')
    expect(policy({ 'cache-control': 'max-age=60', age: '60' }).cacheable).toBe(
      false,
    )
  })

  it.each(['must-revalidate', 'proxy-revalidate'])(
    'does not retain stale data with %s',
    (value) => {
      const result = policy({ 'cache-control': `max-age=60, ${value}` })
      expect(result.expiresAt).toBe(result.freshUntil)
    },
  )

  it.each([
    { age: 'invalid' },
    { date: 'invalid' },
    { expires: 'invalid' },
    { expires: '0' },
  ])(
    'does not cache malformed or expired lifetime metadata (%#)',
    (headers) => {
      expect(policy(headers).cacheable).toBe(false)
    },
  )
})

describe('bounded Last.fm client', () => {
  function client(response: Response) {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response)
    const report = vi.fn<Reporter>()
    const options = {
      apiKey: 'synthetic-key',
      fetch: fetcher,
      report,
      clock: new FakeClock(),
    }
    return { fetcher, report, options }
  }

  it('makes one fixed, encoded HTTPS request and returns a normalised snapshot', async () => {
    const { fetcher, options } = client(
      Response.json(getLastfmFixture('playing')),
    )
    const result = await fetchRecentTracks('Demo_User-1', options)
    expect(result.user).toBe('Demo_User-1')
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [input, init] = fetcher.mock.calls[0] ?? []
    expect(input).toBeInstanceOf(URL)
    const url = new URL(String(input))
    expect(url.origin + url.pathname).toBe('https://ws.audioscrobbler.com/2.0/')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      method: 'user.getrecenttracks',
      user: 'Demo_User-1',
      api_key: 'synthetic-key',
      format: 'json',
      extended: '0',
      page: '1',
      limit: '21',
    })
    expect(init).toMatchObject({
      method: 'GET',
      redirect: 'manual',
      cache: 'no-store',
    })
    expect(result.recentTracks).toHaveLength(20)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects a bad username or absent operator key before calling fetch', async () => {
    const { fetcher, options } = client(
      Response.json(getLastfmFixture('playing')),
    )
    await expect(
      fetchRecentTracks('demo&injected=true', options),
    ).rejects.toMatchObject({
      status: 400,
    })
    await expect(
      fetchRecentTracks('demo', { ...options, apiKey: '' }),
    ).rejects.toMatchObject({
      kind: 'operator',
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    [29, 'upstream_rate_limit', 503],
    [11, 'upstream_transient', 503],
    [16, 'upstream_transient', 503],
    [4, 'operator', 503],
    [10, 'operator', 503],
    [26, 'operator', 503],
    [999, 'upstream_invalid', 502],
    [6, 'upstream_invalid', 502],
  ] as const)(
    'handles provider error %i inside HTTP 200 before track parsing',
    async (code, kind, status) => {
      const { fetcher, report, options } = client(
        Response.json({
          error: code,
          message: 'private-provider-detail',
          ...getLastfmFixture('playing'),
        }),
      )
      await expect(fetchRecentTracks('demo', options)).rejects.toMatchObject({
        kind,
        status,
        providerCode: code,
      })
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(report.mock.calls)).not.toContain(
        'private-provider-detail',
      )
      expect(JSON.stringify(report.mock.calls)).not.toContain('synthetic-key')
    },
  )

  it.each([
    [429, 'upstream_rate_limit', 503],
    [500, 'upstream_transient', 503],
    [503, 'upstream_transient', 503],
    [403, 'upstream_invalid', 502],
    [302, 'upstream_invalid', 502],
    [307, 'upstream_invalid', 502],
  ] as const)(
    'classifies HTTP %i without following redirects or retrying',
    async (status, kind, mapped) => {
      const { fetcher, options } = client(
        Response.json(
          {},
          {
            status,
            headers: {
              'Retry-After': '90',
              Location: 'https://unapproved.example',
            },
          },
        ),
      )
      await expect(fetchRecentTracks('demo', options)).rejects.toMatchObject({
        kind,
        status: mapped,
        ...(status === 429 ? { retryAfterSeconds: 90 } : {}),
      })
      expect(fetcher).toHaveBeenCalledTimes(1)
    },
  )

  it('still serves a successful no-store response to the initiating request', async () => {
    const { options } = client(
      Response.json(getLastfmFixture('playing'), {
        headers: { 'Cache-Control': 'no-store' },
      }),
    )
    expect(await fetchRecentTracks('demo', options)).toMatchObject({
      cacheable: false,
      nowPlaying: { title: 'Synthetic Current Signal' },
      freshUntil: '2026-10-01T00:00:30.000Z',
      expiresAt: '2026-10-01T00:00:30.000Z',
    })
  })

  it.each([
    new Response('{not json'),
    new Response(new Uint8Array([0xff, 0xfe])),
    new Response(null),
    Response.json({ error: '29' }),
    Response.json(getLastfmFixture('malformed')),
  ])(
    'rejects invalid JSON, UTF-8, bodies and envelope types (%#)',
    async (response) => {
      const { options } = client(response)
      await expect(fetchRecentTracks('demo', options)).rejects.toMatchObject({
        kind: 'upstream_invalid',
      })
    },
  )

  it('enforces the decoded streaming bound rather than trusting Content-Length', async () => {
    const { options, fetcher } = client(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(SERVICE_LIMITS.maxUpstreamBytes))
            controller.enqueue(new Uint8Array(1))
            controller.close()
          },
        }),
        { headers: { 'Content-Length': '1' } },
      ),
    )
    await expect(fetchRecentTracks('demo', options)).rejects.toMatchObject({
      kind: 'upstream_invalid',
    })
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  })

  it('accepts exactly the maximum decoded body size', async () => {
    const json = JSON.stringify(getLastfmFixture('empty'))
    const body =
      json + ' '.repeat(SERVICE_LIMITS.maxUpstreamBytes - json.length)
    const { options } = client(new Response(body))
    expect((await fetchRecentTracks('demo', options)).recentTracks).toEqual([])
  })

  it('maps transport and body-stream failures to safe transient errors without retries', async () => {
    const { options, fetcher, report } = client(Response.json({}))
    fetcher.mockRejectedValueOnce(new Error('private-url-and-key'))
    await expect(fetchRecentTracks('demo', options)).rejects.toMatchObject({
      kind: 'upstream_transient',
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    fetcher.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('private-body-error'))
          },
        }),
      ),
    )
    await expect(fetchRecentTracks('demo', options)).rejects.toMatchObject({
      kind: 'upstream_transient',
    })
    expect(JSON.stringify(report.mock.calls)).not.toContain('private-')
  })

  it.each(['fetch', 'body'] as const)(
    'bounds a stalled %s at 4000 ms and aborts it',
    async (stage) => {
      vi.useFakeTimers()
      const { options, fetcher } = client(
        new Response(new ReadableStream({ start() {} })),
      )
      if (stage === 'fetch') {
        fetcher.mockImplementation(() => new Promise(() => {}))
      }
      const result = fetchRecentTracks('demo', options)
      const assertion = expect(result).rejects.toMatchObject({
        kind: 'upstream_transient',
      })
      await vi.advanceTimersByTimeAsync(4000)
      await assertion
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    },
  )

  it('does not process a fetch response arriving after its deadline', async () => {
    vi.useFakeTimers()
    const { options, fetcher, report } = client(Response.json({}))
    const pending = Promise.withResolvers<Response>()
    fetcher.mockReturnValueOnce(pending.promise)
    const result = fetchRecentTracks('demo', options)
    const assertion = expect(result).rejects.toMatchObject({
      kind: 'upstream_transient',
    })
    await vi.advanceTimersByTimeAsync(4000)
    await assertion
    pending.resolve(Response.json(getLastfmFixture('playing')))
    await vi.advanceTimersByTimeAsync(0)
    expect(report.mock.calls.map(([event]) => event.event)).toEqual([
      'LASTFM_FAILED',
    ])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('releases a body reader when the fetch transport propagates cancellation', async () => {
    vi.useFakeTimers()
    const { options, fetcher } = client(Response.json({}))
    const response = new Response(
      new ReadableStream({
        start(controller) {
          fetcher.mockImplementation(async (_input, init) => {
            init?.signal?.addEventListener('abort', () => {
              controller.error(new Error('synthetic-transport-abort'))
            })
            return response
          })
        },
      }),
    )
    const result = fetchRecentTracks('demo', options)
    const assertion = expect(result).rejects.toMatchObject({
      kind: 'upstream_transient',
    })
    await vi.advanceTimersByTimeAsync(4000)
    await assertion
    expect(response.body?.locked).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Retry-After parsing', () => {
  it('accepts seconds and a future HTTP date', () => {
    expect(parseRetryAfter('90', now)).toBe(90_000)
    expect(parseRetryAfter(new Date(now + 120_000).toUTCString(), now)).toBe(
      120_000,
    )
  })
  it.each([
    null,
    '-1',
    '1.5',
    '1e3',
    'invalid',
    '999999999999999999999',
    'Thu, 01 Jan 1970 00:00:00 GMT',
  ])('rejects malformed, unrepresentable or past values %s', (value) =>
    expect(parseRetryAfter(value, now)).toBeNull(),
  )
})

it('validates stored snapshots and strips unrecognised fields', () => {
  const snapshot = normaliseRecentTracks(
    getLastfmFixture('playing'),
    'demo',
    now,
  )
  expect(
    parseStoredSnapshot(
      JSON.stringify({
        ...snapshot,
        secretField: 'must-not-be-returned',
        nowPlaying: {
          ...snapshot.nowPlaying,
          secretField: 'must-not-be-returned',
        },
      }),
    ),
  ).toEqual(snapshot)
  for (const changes of [
    { user: 'bad&user' },
    { cacheable: false },
    { expiresAt: FIXED_TIME },
    { freshUntil: 'invalid' },
    { recentTracks: [{ title: 'incomplete' }] },
    { expiresAt: '2026-10-01T00:05:00.001Z' },
    { nowPlaying: { ...snapshot.nowPlaying, url: 'https://other.example' } },
    {
      nowPlaying: {
        ...snapshot.nowPlaying,
        url: `https://last.fm/${'x'.repeat(4096)}`,
      },
    },
    {
      nowPlaying: {
        ...snapshot.nowPlaying,
        artworkDataUrl: 'https://lastfm.freetls.fastly.net/i/u/64s/a.png',
      },
    },
  ]) {
    expect(() =>
      parseStoredSnapshot(JSON.stringify({ ...snapshot, ...changes })),
    ).toThrow()
  }
  const pngDataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const withArtwork = {
    ...snapshot,
    nowPlaying:
      snapshot.nowPlaying === null
        ? null
        : { ...snapshot.nowPlaying, artworkDataUrl: pngDataUrl },
  }
  expect(parseStoredSnapshot(JSON.stringify(withArtwork))).toEqual(withArtwork)
})

describe('Now Playing cover art extraction and fetching', () => {
  const samplePng = Uint8Array.from(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ),
  )

  it('extracts the medium Last.fm CDN cover URL and ignores the default star placeholder', () => {
    const fixture = getLastfmFixture('playing')
    const first = fixture.recenttracks.track[0]
    if (first === undefined) throw new Error('Missing current track fixture.')
    Object.assign(first, {
      image: [
        {
          size: 'small',
          '#text':
            'https://lastfm.freetls.fastly.net/i/u/34s/2a96cbd8b46e442fc41c2b86b821562f.png',
        },
        {
          size: 'medium',
          '#text':
            'https://lastfm.freetls.fastly.net/i/u/64s/abcd1234abcd1234abcd1234abcd1234.jpg',
        },
      ],
    })
    expect(extractCurrentArtworkUrl(fixture)).toBe(
      'https://lastfm.freetls.fastly.net/i/u/64s/abcd1234abcd1234abcd1234abcd1234.jpg',
    )
    Object.assign(first, {
      image: [
        {
          size: 'medium',
          '#text':
            'https://lastfm-img.freetls.fastly.net/i/u/64s/abcd1234abcd1234abcd1234abcd1234.png',
        },
      ],
    })
    expect(extractCurrentArtworkUrl(fixture)).toBe(
      'https://lastfm-img.freetls.fastly.net/i/u/64s/abcd1234abcd1234abcd1234abcd1234.png',
    )
    Object.assign(first, {
      image: [
        {
          size: 'medium',
          '#text':
            'https://lastfm.freetls.fastly.net/i/u/64s/2a96cbd8b46e442fc41c2b86b821562f.png',
        },
      ],
    })
    expect(extractCurrentArtworkUrl(fixture)).toBeNull()
  })

  it('fetches and base64-encodes valid Now Playing cover art, and fails open if artwork fails', async () => {
    const fixture = getLastfmFixture('playing')
    const first = fixture.recenttracks.track[0]
    if (first === undefined) throw new Error('Missing current track fixture.')
    Object.assign(first, {
      image: [
        {
          size: 'medium',
          '#text':
            'https://lastfm.freetls.fastly.net/i/u/64s/abcd1234abcd1234abcd1234abcd1234.png',
        },
      ],
    })
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(fixture))
      .mockResolvedValueOnce(
        new Response(samplePng, { headers: { 'Content-Type': 'image/png' } }),
      )
    const report = vi.fn<Reporter>()
    const result = await fetchRecentTracks('demo', {
      apiKey: 'synthetic-key',
      fetch: fetcher,
      report,
      clock: new FakeClock(),
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(result.nowPlaying?.artworkDataUrl).toMatch(
      /^data:image\/png;base64,/u,
    )

    fetcher
      .mockResolvedValueOnce(Response.json(fixture))
      .mockResolvedValueOnce(new Response('not-an-image', { status: 200 }))
    const fallback = await fetchRecentTracks('demo', {
      apiKey: 'synthetic-key',
      fetch: fetcher,
      report,
      clock: new FakeClock(),
    })
    expect(fallback.nowPlaying?.title).toBe('Synthetic Current Signal')
    expect(fallback.nowPlaying?.artworkDataUrl).toBeUndefined()
    expect(report).toHaveBeenCalledWith({ event: 'LASTFM_ARTWORK_OMITTED' })

    const gifBytes = new Uint8Array([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00,
    ])
    const apngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x08,
      0x61, 0x63, 0x54, 0x4c, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
    ])
    for (const animatedBytes of [gifBytes, apngBytes]) {
      fetcher
        .mockResolvedValueOnce(Response.json(fixture))
        .mockResolvedValueOnce(new Response(animatedBytes, { status: 200 }))
      const rejected = await fetchRecentTracks('demo', {
        apiKey: 'synthetic-key',
        fetch: fetcher,
        report,
        clock: new FakeClock(),
      })
      expect(rejected.nowPlaying?.artworkDataUrl).toBeUndefined()
    }
  })
})
