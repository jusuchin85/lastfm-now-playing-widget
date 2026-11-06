import { parseWidgetData } from '../shared/decode.js'
import { safeArtworkDataUrl, safeLastfmUrl } from '../shared/links.js'
import type { Track, WidgetData } from '../shared/model.js'
import {
  POLLING_POLICY,
  parseRecentOptions,
  parseWidgetOptions,
  type RecentOptions,
  WIDGET_LIMITS,
} from '../shared/options.js'
import {
  deriveDisplayState,
  formatTrackMetadata,
  formatUtcTime,
} from '../shared/presentation.js'
import { parseRetryAfter } from '../shared/retry.js'
import { onDocumentReady, requireElement } from './dom.js'

interface VisibilitySource {
  readonly hidden: boolean
  addEventListener(type: 'visibilitychange', listener: () => void): void
  removeEventListener(type: 'visibilitychange', listener: () => void): void
}

export interface PollingOptions {
  readonly initialData: WidgetData | null
  readonly options: RecentOptions
  readonly visibility: VisibilitySource
  readonly onDisplay: (data: WidgetData | null, now: number) => void
  readonly onError: (message: string) => void
  readonly fetch?: typeof fetch
  readonly now?: () => number
  readonly retryAt?: number
}

class RefreshError extends Error {
  constructor(
    readonly retryAfterMs = 0,
    readonly discardData = false,
  ) {
    super('Listening data could not be refreshed.')
  }
}

export function scheduleNextPoll(
  now: number,
  failures = 0,
  retryAfterMs = 0,
): number {
  if (
    !Number.isFinite(now) ||
    !Number.isInteger(failures) ||
    failures < 0 ||
    !Number.isFinite(retryAfterMs) ||
    retryAfterMs < 0
  ) {
    throw new RangeError('Invalid polling schedule.')
  }
  const delay =
    failures === 0
      ? POLLING_POLICY.intervalMs
      : POLLING_POLICY.backoffMs[
          Math.min(failures, POLLING_POLICY.backoffMs.length) - 1
        ]
  if (delay === undefined) throw new RangeError('Missing polling backoff.')
  return now + Math.max(delay, retryAfterMs)
}

async function abortable<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted()
  let cancel = () => {}
  const aborted = new Promise<never>((_resolve, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
  })
  try {
    return await Promise.race([operation, aborted])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

function cancelBody(body: { cancel: () => Promise<void> } | null): void {
  void body
    ?.cancel()
    .catch(() => console.warn('{"event":"WIDGET_BODY_CANCEL_FAILED"}'))
}

async function readData(
  response: Response,
  signal: AbortSignal,
  options: RecentOptions,
): Promise<WidgetData> {
  if (response.body === null) throw new RefreshError(0, true)
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let text = ''
  const cancel = () => cancelBody(reader)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      signal.throwIfAborted()
      const result = await reader.read()
      if (result.done) break
      bytes += result.value.byteLength
      if (bytes > WIDGET_LIMITS.maxDataBytes) throw new RefreshError(0, true)
      text += decoder.decode(result.value, { stream: true })
    }
    text += decoder.decode()
    return parseWidgetData(JSON.parse(text), options)
  } catch (error) {
    if (signal.aborted) throw signal.reason
    throw error instanceof RefreshError ? error : new RefreshError(0, true)
  } finally {
    signal.removeEventListener('abort', cancel)
    await reader.cancel()
    reader.releaseLock()
  }
}

export function startPolling(input: PollingOptions): { stop: () => void } {
  if (input.retryAt !== undefined && !Number.isFinite(input.retryAt)) {
    throw new RangeError('Invalid initial retry deadline.')
  }
  const query = new URLSearchParams({
    user: input.options.user,
    count: String(input.options.count),
  })
  const options = parseRecentOptions(`/?${query}`)
  const clock = input.now ?? Date.now
  const fetcher = input.fetch ?? globalThis.fetch
  let data = input.initialData
  let hidden = input.visibility.hidden
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let controller: AbortController | null = null
  let requestDeadline = Infinity
  let failures = 0
  let retryNotBefore = input.retryAt ?? 0
  let nextPollAt = Math.max(scheduleNextPoll(clock()), retryNotBefore)
  let displayedState = ''

  function display(force = false): void {
    const now = clock()
    const state = deriveDisplayState(data, now).state
    if (force || state !== displayedState) {
      input.onDisplay(data, now)
      displayedState = state
    }
  }

  function clearTimer(): void {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }

  function arm(): void {
    clearTimer()
    if (stopped || hidden) return
    const now = clock()
    const deadlines = [controller === null ? nextPollAt : requestDeadline]
    if (data !== null) {
      const fresh = Date.parse(data.freshUntil)
      const expires = Date.parse(data.expiresAt)
      if (data.state !== 'stale' && fresh > now) deadlines.push(fresh)
      if (expires > now) deadlines.push(expires)
    }
    const delay = Math.max(0, Math.min(...deadlines) - now)
    // Browser timers clamp very long Retry-After values to an immediate timeout.
    timer = setTimeout(tick, Math.min(delay, 2_147_483_647))
  }

  async function refresh(): Promise<void> {
    if (controller !== null || stopped || hidden) return
    const active = new AbortController()
    controller = active
    requestDeadline = clock() + POLLING_POLICY.requestTimeoutMs
    arm()
    try {
      const response = await abortable(
        fetcher(`/api/recent?${query}`, {
          method: 'GET',
          credentials: 'omit',
          mode: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          signal: active.signal,
        }),
        active.signal,
      )
      active.signal.throwIfAborted()
      if (!response.ok) {
        cancelBody(response.body)
        throw new RefreshError(
          parseRetryAfter(response.headers.get('retry-after'), clock()) ?? 0,
          response.status === 502 ||
            (response.status >= 400 &&
              response.status < 500 &&
              response.status !== 429),
        )
      }
      if (
        response.status !== 200 ||
        response.redirected ||
        response.headers
          .get('content-type')
          ?.split(';')[0]
          ?.trim()
          .toLowerCase() !== 'application/json'
      ) {
        cancelBody(response.body)
        throw new RefreshError(0, true)
      }
      const result = await abortable(
        readData(response, active.signal, options),
        active.signal,
      )
      active.signal.throwIfAborted()
      if (deriveDisplayState(result, clock()).state === 'unavailable')
        throw new RefreshError(0, true)
      if (stopped || hidden) return
      data = result
      failures = 0
      retryNotBefore = 0
      nextPollAt = scheduleNextPoll(clock())
      display(true)
    } catch (error) {
      if (
        stopped ||
        active.signal.reason === 'hidden' ||
        active.signal.reason === 'stopped'
      )
        return
      if (error instanceof RefreshError && error.discardData) data = null
      failures = Math.min(failures + 1, POLLING_POLICY.backoffMs.length)
      const retryAfter = error instanceof RefreshError ? error.retryAfterMs : 0
      retryNotBefore = clock() + retryAfter
      nextPollAt = scheduleNextPoll(clock(), failures, retryAfter)
      display(true)
      input.onError(
        `Refresh failed. ${deriveDisplayState(data, clock()).label}. Retrying automatically.`,
      )
    } finally {
      active.abort()
      if (controller === active) {
        controller = null
        requestDeadline = Infinity
      }
      arm()
    }
  }

  function tick(): void {
    timer = undefined
    if (stopped || hidden) return
    display()
    if (controller !== null && clock() >= requestDeadline) {
      controller.abort('timeout')
      // The request's finally block schedules the next timer.
      return
    }
    if (controller === null && clock() >= nextPollAt) void refresh()
    arm()
  }

  function visibilityChanged(): void {
    if (stopped || input.visibility.hidden === hidden) return
    hidden = input.visibility.hidden
    clearTimer()
    if (hidden) {
      controller?.abort('hidden')
      return
    }
    display()
    nextPollAt = Math.max(clock(), retryNotBefore)
    if (controller === null && nextPollAt <= clock()) void refresh()
    arm()
  }

  display()
  input.visibility.addEventListener('visibilitychange', visibilityChanged)
  arm()
  return {
    stop() {
      stopped = true
      clearTimer()
      controller?.abort('stopped')
      input.visibility.removeEventListener(
        'visibilitychange',
        visibilityChanged,
      )
    },
  }
}

const rendered = new WeakMap<
  HTMLElement,
  { current: string; history: string }
>()

function trackNodes(document: Document, track: Track): HTMLElement[] {
  const title = document.createElement('p')
  title.className = 'track-title'
  const text = document.createElement('bdi')
  text.textContent = track.title
  const url = safeLastfmUrl(track.url)
  if (url === null) {
    title.append(text)
  } else {
    const link = document.createElement('a')
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.setAttribute('aria-label', `${track.title} (opens in a new tab)`)
    link.append(text)
    title.append(link)
  }
  const metadata = document.createElement('p')
  metadata.className = 'track-metadata'
  const detail = document.createElement('bdi')
  detail.textContent = formatTrackMetadata(track)
  metadata.append(detail)
  return [title, metadata]
}

export function renderWidgetData(
  root: HTMLElement,
  data: WidgetData | null,
  now = Date.now(),
): void {
  const document = root.ownerDocument
  const display = deriveDisplayState(data, now)
  const current = display.nowPlaying ?? display.lastSeenPlaying
  const currentKey = JSON.stringify(current ?? display.message)
  const historyKey = JSON.stringify(display.recentTracks)
  const previous = rendered.get(root)
  requireElement(root, 'h2#current-heading').textContent = display.currentLabel
  if (previous?.current !== currentKey) {
    const panel = requireElement(root, 'div#current-track')
    if (current === null) {
      panel.classList.remove('has-cover')
      const message = document.createElement('p')
      message.className = 'status-message'
      message.textContent = display.message
      panel.replaceChildren(message)
    } else {
      const artwork =
        current.artworkDataUrl === undefined || current.artworkDataUrl === null
          ? null
          : safeArtworkDataUrl(current.artworkDataUrl)
      panel.classList.toggle('has-cover', artwork !== null)
      if (artwork === null) {
        panel.replaceChildren(...trackNodes(document, current))
      } else {
        const cover = document.createElement('img')
        cover.id = 'current-cover'
        cover.className = 'current-cover'
        cover.src = artwork
        cover.alt = ''
        cover.width = 40
        cover.height = 40
        panel.replaceChildren(cover, ...trackNodes(document, current))
      }
    }
  }
  if (previous?.history !== historyKey) {
    const list = requireElement<HTMLOListElement>(root, 'ol#recent-tracks')
    list.replaceChildren(
      ...display.recentTracks.map((track) => {
        const row = document.createElement('li')
        row.className = 'track'
        const time = document.createElement('time')
        time.className = 'completed-time'
        time.dateTime = track.playedAt
        time.textContent = formatUtcTime(track.playedAt)
        row.append(...trackNodes(document, track), time)
        return row
      }),
    )
  }
  let empty = root.querySelector<HTMLParagraphElement>('p#history-empty')
  if (display.recentTracks.length === 0) {
    if (empty === null) {
      empty = document.createElement('p')
      empty.id = 'history-empty'
      empty.className = 'history-empty'
      requireElement(root, '.history-body').prepend(empty)
    }
    empty.textContent = display.historyMessage
  } else {
    empty?.remove()
  }
  if (data !== null) {
    root.dataset.fetchedAt = data.fetchedAt
    root.dataset.freshUntil = data.freshUntil
    root.dataset.expiresAt = data.expiresAt
  }
  const fetchedAt = root.dataset.fetchedAt
  if (fetchedAt !== undefined) {
    const time = document.createElement('time')
    time.dateTime = fetchedAt
    time.textContent = formatUtcTime(fetchedAt)
    requireElement(root, 'p#fetch-time').replaceChildren('Checked ', time)
  }
  root.dataset.state = display.state
  requireElement(root, 'p#widget-status').textContent =
    display.warning ?? display.label
  document.title = `${root.dataset.user} on Last.fm: ${display.label}`
  rendered.set(root, { current: currentKey, history: historyKey })
}

export function expireDisplayedState(
  root: HTMLElement,
  data: WidgetData | null,
  now = Date.now(),
): void {
  if (root.dataset.state !== deriveDisplayState(data, now).state)
    renderWidgetData(root, data, now)
}

export function startEmbed(root: HTMLElement): { stop: () => void } {
  const options = parseWidgetOptions(
    `/?${new URLSearchParams({
      user: root.dataset.user ?? '',
      count: root.dataset.count ?? '',
      theme: root.dataset.theme ?? '',
      width: root.dataset.width ?? '',
    })}`,
  )
  const template = requireElement<HTMLTemplateElement>(
    root,
    'template#widget-data',
  )
  const raw: unknown = JSON.parse(template.content.textContent ?? '')
  const data = raw === null ? null : parseWidgetData(raw, options)
  template.remove()
  expireDisplayedState(root, data)
  return startPolling({
    options,
    initialData: data,
    visibility: root.ownerDocument,
    ...(root.dataset.retryAt === undefined
      ? {}
      : { retryAt: Date.parse(root.dataset.retryAt) }),
    onDisplay: (value, now) => renderWidgetData(root, value, now),
    onError: (message) => {
      requireElement(root, 'p#widget-status').textContent = message
    },
  })
}

onDocumentReady(() =>
  startEmbed(requireElement(document, 'main#lastfm-widget')),
)
