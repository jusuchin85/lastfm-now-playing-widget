export interface Clock {
  now(): number
}

export const systemClock: Clock = { now: () => Date.now() }
export const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

export interface Diagnostic {
  readonly event:
    | 'LASTFM_FETCHED'
    | 'LASTFM_FAILED'
    | 'LASTFM_LINK_OMITTED'
    | 'LASTFM_ARTWORK_OMITTED'
    | 'LASTFM_MULTIPLE_CURRENT'
    | 'LASTFM_CACHE_POLICY_INVALID'
    | 'STORAGE_FAILED'
    | 'CLIENT_IDENTITY_UNKNOWN'
    | 'REFRESH_FAILED'
    | 'RENDER_FAILED'
    | 'RENDER_GLYPH_UNSUPPORTED'
    | 'RENDER_LINK_OMITTED'
    | 'HTTP_FAILED'
    | 'CONFIGURATION_FAILED'
  readonly requestId?: string
  readonly durationMs?: number
  readonly providerCode?: number
  readonly count?: number
}

export type Reporter = (diagnostic: Diagnostic) => void

export const reportDiagnostic: Reporter = (diagnostic) => {
  console.warn(JSON.stringify(diagnostic))
}

export async function withDeadline<T>(
  milliseconds: number,
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutError: () => Error,
  parent?: AbortSignal,
): Promise<T> {
  if (parent?.aborted) {
    throw parent.reason
  }
  const controller = new AbortController()
  const onParentAbort = () => controller.abort(parent?.reason)
  parent?.addEventListener('abort', onParentAbort, { once: true })
  const timer = setTimeout(() => controller.abort(timeoutError()), milliseconds)
  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener(
      'abort',
      () => reject(controller.signal.reason),
      {
        once: true,
      },
    )
  })
  try {
    return await Promise.race([operation(controller.signal), aborted])
  } finally {
    clearTimeout(timer)
    parent?.removeEventListener('abort', onParentAbort)
    controller.abort()
  }
}
