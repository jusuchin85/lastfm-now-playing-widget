import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scheduleNextPoll, startPolling } from '../../src/browser/embed.js'
import { parseWidgetData } from '../../src/shared/decode.js'
import type { WidgetData } from '../../src/shared/model.js'
import { POLLING_POLICY, WIDGET_LIMITS } from '../../src/shared/options.js'
import { deriveDisplayState } from '../../src/shared/presentation.js'
import { FIXED_TIME } from '../helpers/fake-clock.js'
import { playingWidget } from '../helpers/render-fixture.js'

class Visibility extends EventTarget {
  hidden = false

  setHidden(hidden: boolean) {
    this.hidden = hidden
    this.dispatchEvent(new Event('visibilitychange'))
  }
}

const controls: { stop: () => void }[] = []
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(FIXED_TIME)
})
afterEach(() => {
  for (const control of controls.splice(0)) control.stop()
  vi.useRealTimers()
})

function freshData(): WidgetData {
  return {
    ...playingWidget(),
    fetchedAt: new Date(Date.now()).toISOString(),
    freshUntil: new Date(Date.now() + 30_000).toISOString(),
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  }
}

function context(hidden = false, retryAt?: number) {
  const visibility = new Visibility()
  visibility.hidden = hidden
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(freshData()))
  const onDisplay = vi.fn<(data: WidgetData | null, now: number) => void>()
  const onError = vi.fn<(message: string) => void>()
  const control = startPolling({
    initialData: playingWidget(),
    options: { user: 'demo', count: 10 },
    visibility,
    fetch: fetcher,
    onDisplay,
    onError,
    ...(retryAt === undefined ? {} : { retryAt }),
  })
  controls.push(control)
  const states = () =>
    onDisplay.mock.calls.map(
      ([data, now]) => deriveDisplayState(data, now).state,
    )
  return { visibility, fetcher, onDisplay, onError, control, states }
}

describe('visible polling and display deadlines', () => {
  it('waits 30 seconds, expires the old active label first, and refreshes once', async () => {
    const fixture = context()
    expect(fixture.states()).toEqual(['playing'])
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(fixture.fetcher).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(fixture.fetcher).toHaveBeenCalledOnce()
    expect(fixture.states()).toEqual(['playing', 'stale', 'playing'])
    expect(fixture.onError).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    expect(fixture.fetcher).toHaveBeenCalledWith(
      '/api/recent?user=demo&count=10',
      expect.objectContaining({
        method: 'GET',
        mode: 'same-origin',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: expect.any(AbortSignal),
      }),
    )
  })

  it('keeps one request and one timer while a refresh is pending', async () => {
    const fixture = context()
    let resolve: (response: Response) => void = () => {}
    fixture.fetcher.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.states().at(-1)).toBe('stale')
    await vi.advanceTimersByTimeAsync(14_000)
    expect(fixture.fetcher).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(1)
    resolve(Response.json(freshData()))
    await vi.advanceTimersByTimeAsync(0)
    expect(fixture.states().at(-1)).toBe('playing')
    await vi.advanceTimersByTimeAsync(29_999)
    expect(fixture.fetcher).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(fixture.fetcher).toHaveBeenCalledTimes(2)
  })

  it('times out a stuck request and ignores its late success', async () => {
    const fixture = context()
    let resolve: (response: Response) => void = () => {}
    fixture.fetcher.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    await vi.advanceTimersByTimeAsync(30_000 + POLLING_POLICY.requestTimeoutMs)
    const signal = fixture.fetcher.mock.calls[0]?.[1]?.signal
    expect(signal?.aborted).toBe(true)
    expect(fixture.onError).toHaveBeenCalledOnce()
    expect(fixture.states().at(-1)).toBe('stale')
    const updates = fixture.onDisplay.mock.calls.length
    resolve(Response.json(freshData()))
    await vi.advanceTimersByTimeAsync(0)
    expect(fixture.onDisplay).toHaveBeenCalledTimes(updates)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.fetcher).toHaveBeenCalledTimes(2)
  })

  it('expires retained data even when every refresh fails', async () => {
    const fixture = context()
    fixture.fetcher.mockRejectedValue(
      new TypeError('Synthetic network failure'),
    )
    await vi.advanceTimersByTimeAsync(299_999)
    expect(fixture.states().at(-1)).toBe('stale')
    await vi.advanceTimersByTimeAsync(1)
    expect(fixture.states().at(-1)).toBe('unavailable')
    expect(fixture.onDisplay.mock.calls.at(-1)?.[0]?.fetchedAt).toBe(FIXED_TIME)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('cancels a stalled body as part of the same request deadline', async () => {
    const fixture = context()
    const cancel = vi.fn()
    fixture.fetcher.mockResolvedValueOnce(
      new Response(new ReadableStream<Uint8Array>({ cancel }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    await vi.advanceTimersByTimeAsync(45_000)
    expect(cancel).toHaveBeenCalledOnce()
    expect(fixture.onError).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(1)
  })

  it.each([200, 503])(
    'bounds a stuck body cancellation on HTTP %i',
    async (status) => {
      const fixture = context()
      fixture.fetcher.mockResolvedValueOnce(
        new Response(
          new ReadableStream<Uint8Array>({
            cancel: () => new Promise(() => {}),
          }),
          { status, headers: { 'Content-Type': 'text/html' } },
        ),
      )
      await vi.advanceTimersByTimeAsync(45_000)
      expect(fixture.onError).toHaveBeenCalledOnce()
      expect(fixture.fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(fixture.fetcher).toHaveBeenCalledTimes(2)
    },
  )
})

describe('visibility and cancellation', () => {
  it('does no hidden polling and reclassifies expired data before one resume refresh', async () => {
    const fixture = context(true)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(fixture.fetcher).not.toHaveBeenCalled()
    fixture.visibility.setHidden(false)
    expect(fixture.states().at(-1)).toBe('unavailable')
    fixture.visibility.setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(fixture.fetcher).toHaveBeenCalledOnce()
    expect(fixture.states().at(-1)).toBe('playing')
  })

  it('aborts an in-flight request on hiding, does not count it as a failure, and resumes once', async () => {
    const fixture = context()
    fixture.fetcher.mockImplementationOnce(() => new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(30_000)
    fixture.visibility.setHidden(true)
    fixture.visibility.setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(fixture.fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(fixture.fetcher).toHaveBeenCalledTimes(2)
    expect(fixture.onError).not.toHaveBeenCalled()
    expect(fixture.states().at(-1)).toBe('playing')
    expect(vi.getTimerCount()).toBe(1)
  })

  it('pauses backoff while hidden without polling in the background', async () => {
    const fixture = context()
    fixture.fetcher.mockRejectedValue(new TypeError('Synthetic failure'))
    await vi.advanceTimersByTimeAsync(30_000)
    fixture.visibility.setHidden(true)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(fixture.fetcher).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    fixture.visibility.setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(fixture.fetcher).toHaveBeenCalledTimes(2)
  })

  it('removes listeners and aborts pending work when stopped', async () => {
    const fixture = context()
    const remove = vi.spyOn(fixture.visibility, 'removeEventListener')
    fixture.fetcher.mockImplementationOnce(() => new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(30_000)
    fixture.control.stop()
    await vi.advanceTimersByTimeAsync(600_000)
    fixture.visibility.setHidden(true)
    fixture.visibility.setHidden(false)
    expect(fixture.fetcher).toHaveBeenCalledOnce()
    expect(fixture.onError).not.toHaveBeenCalled()
    expect(remove).toHaveBeenCalledWith(
      'visibilitychange',
      expect.any(Function),
    )
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('backoff and error handling', () => {
  it('honours a Retry-After supplied with the initial HTML response', async () => {
    const fixture = context(false, Date.now() + 90_000)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.fetcher).not.toHaveBeenCalled()
    fixture.visibility.setHidden(true)
    fixture.visibility.setHidden(false)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(fixture.fetcher).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(fixture.fetcher).toHaveBeenCalledOnce()
  })

  it('uses 30/60/120/300-second error delays and resets after success', async () => {
    const fixture = context()
    fixture.fetcher.mockRejectedValue(new TypeError('Synthetic failure'))
    await vi.advanceTimersByTimeAsync(30_000)
    let calls = 1
    for (const delay of [30_000, 60_000, 120_000, 300_000, 300_000]) {
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(fixture.fetcher).toHaveBeenCalledTimes(calls)
      await vi.advanceTimersByTimeAsync(1)
      expect(fixture.fetcher).toHaveBeenCalledTimes(++calls)
    }
    fixture.fetcher.mockImplementation(async () => Response.json(freshData()))
    await vi.advanceTimersByTimeAsync(300_000)
    expect(fixture.states().at(-1)).toBe('playing')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.fetcher).toHaveBeenCalledTimes(calls + 2)
  })

  it.each(['200', 'Thu, 01 Oct 2026 00:03:50 GMT'])(
    'honours longer Retry-After %s across visibility changes',
    async (retryAfter) => {
      const fixture = context()
      fixture.fetcher.mockResolvedValueOnce(
        new Response('Synthetic failure', {
          status: 429,
          headers: { 'Retry-After': retryAfter },
        }),
      )
      await vi.advanceTimersByTimeAsync(30_000)
      fixture.visibility.setHidden(true)
      await vi.advanceTimersByTimeAsync(1000)
      fixture.visibility.setHidden(false)
      await vi.advanceTimersByTimeAsync(198_999)
      expect(fixture.fetcher).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(1)
      expect(fixture.fetcher).toHaveBeenCalledTimes(2)
    },
  )

  it('does not overflow a browser timer for a very long Retry-After', async () => {
    const fixture = context()
    fixture.fetcher.mockResolvedValueOnce(
      new Response(null, {
        status: 429,
        headers: { 'Retry-After': '3000000' },
      }),
    )
    await vi.advanceTimersByTimeAsync(300_000)
    expect(fixture.fetcher).toHaveBeenCalledOnce()
    expect(fixture.states().at(-1)).toBe('unavailable')
    expect(vi.getTimerCount()).toBe(1)
  })

  it.each(['-1', '1e4', 'tomorrow'])(
    'ignores invalid Retry-After %s without losing backoff',
    async (value) => {
      const fixture = context()
      fixture.fetcher.mockResolvedValueOnce(
        new Response(null, { status: 503, headers: { 'Retry-After': value } }),
      )
      await vi.advanceTimersByTimeAsync(59_999)
      expect(fixture.fetcher).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(1)
      expect(fixture.fetcher).toHaveBeenCalledTimes(2)
    },
  )

  it.each([400, 404, 405, 502])(
    'clears saved data for terminal HTTP %i without showing server messages',
    async (status) => {
      const fixture = context()
      fixture.fetcher.mockResolvedValueOnce(
        new Response('synthetic-private-error https://secret.example', {
          status,
        }),
      )
      await vi.advanceTimersByTimeAsync(30_000)
      expect(fixture.onDisplay.mock.calls.at(-1)?.[0]).toBeNull()
      expect(fixture.states().at(-1)).toBe('unavailable')
      expect(fixture.onError).toHaveBeenCalledWith(
        'Refresh failed. Listening data unavailable. Retrying automatically.',
      )
    },
  )

  it.each([429, 503])(
    'retains only the original observation on transient HTTP %i',
    async (status) => {
      const fixture = context()
      fixture.fetcher.mockResolvedValueOnce(new Response(null, { status }))
      await vi.advanceTimersByTimeAsync(30_000)
      expect(fixture.states().at(-1)).toBe('stale')
      expect(fixture.onDisplay.mock.calls.at(-1)?.[0]?.fetchedAt).toBe(
        FIXED_TIME,
      )
    },
  )

  it('accepts genuine empty and stale states without fabricating playback', async () => {
    const fixture = context()
    const playing = playingWidget()
    fixture.fetcher.mockImplementationOnce(async () =>
      Response.json({
        ...freshData(),
        state: 'empty',
        nowPlaying: null,
        lastSeenPlaying: null,
        recentTracks: [],
      }),
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.states().at(-1)).toBe('empty')
    fixture.fetcher.mockResolvedValueOnce(
      Response.json({
        ...playing,
        state: 'stale',
        nowPlaying: null,
        lastSeenPlaying: playing.nowPlaying,
      }),
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fixture.states().at(-1)).toBe('stale')
  })

  it.each([
    () => Response.json({ ...playingWidget(), user: 'other' }),
    () => Response.json({ ...playingWidget(), nowPlaying: null }),
    () =>
      new Response('{bad', { headers: { 'Content-Type': 'application/json' } }),
    () =>
      new Response(new Uint8Array([0xc3, 0x28]), {
        headers: { 'Content-Type': 'application/json' },
      }),
    () =>
      new Response('<html>not JSON</html>', {
        headers: { 'Content-Type': 'text/html' },
      }),
  ])(
    'rejects malformed API data rather than keeping an active state (%#)',
    async (response) => {
      const fixture = context()
      fixture.fetcher.mockResolvedValueOnce(response())
      await vi.advanceTimersByTimeAsync(30_000)
      expect(fixture.states().at(-1)).toBe('unavailable')
      expect(fixture.onError).toHaveBeenCalledOnce()
    },
  )

  it('enforces the actual streamed byte limit and cancels unread data', async () => {
    const fixture = context()
    const cancel = vi.fn()
    fixture.fetcher.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(WIDGET_LIMITS.maxDataBytes + 1))
          },
          cancel,
        }),
        {
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': '1',
          },
        },
      ),
    )
    await vi.advanceTimersByTimeAsync(30_000)
    expect(cancel).toHaveBeenCalledOnce()
    expect(fixture.states().at(-1)).toBe('unavailable')
  })

  it('rejects impossible schedule inputs explicitly', () => {
    expect(scheduleNextPoll(1000, 0)).toBe(31_000)
    expect(scheduleNextPoll(1000, 3, 200_000)).toBe(201_000)
    for (const failures of [-1, 1.5, NaN])
      expect(() => scheduleNextPoll(0, failures)).toThrow()
    expect(() => scheduleNextPoll(NaN)).toThrow()
  })
})

describe('normalised response decoding', () => {
  it('strips incidental fields and preserves full text and repeated plays', () => {
    const data = playingWidget()
    const first = data.recentTracks[0]
    if (first === undefined) throw new Error('Missing fixture history.')
    const value = {
      ...data,
      apiKey: 'synthetic-secret',
      nowPlaying: { ...data.nowPlaying, apiKey: 'synthetic-secret' },
      recentTracks: [first, first],
    }
    const parsed = parseWidgetData(value, { user: 'demo', count: 10 })
    expect(JSON.stringify(parsed)).not.toContain('synthetic-secret')
    expect(parsed.recentTracks).toEqual([first, first])
  })

  it('omits unsafe links with a metadata-free diagnostic', () => {
    const data = playingWidget()
    const omitted = vi.fn()
    const result = parseWidgetData(
      {
        ...data,
        nowPlaying: { ...data.nowPlaying, url: 'javascript:alert(1)' },
      },
      { user: 'demo', count: 10 },
      omitted,
    )
    expect(result.nowPlaying?.url).toBeNull()
    expect(omitted).toHaveBeenCalledExactlyOnceWith()
  })

  it.each([
    { requestedCount: 20 },
    { profileUrl: 'https://evil.example' },
    { state: 'unavailable' },
    { recentTracks: Array(21).fill(playingWidget().recentTracks[0]) },
    { warning: 42 },
    { fetchedAt: 'not-a-date' },
    { freshUntil: FIXED_TIME },
    { expiresAt: '2030-01-01T00:00:00.000Z' },
    { nowPlaying: { ...playingWidget().nowPlaying, title: 'x'.repeat(4097) } },
  ])('rejects invalid contracts: %j', (override) => {
    expect(() =>
      parseWidgetData(
        { ...playingWidget(), ...override },
        { user: 'demo', count: 10 },
      ),
    ).toThrow()
  })
})
