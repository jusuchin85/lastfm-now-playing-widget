export const WIDGET_THEMES = ['dark', 'light'] as const
export const WIDGET_WIDTHS = [320, 480, 600, 800] as const

export type WidgetTheme = (typeof WIDGET_THEMES)[number]
export type WidgetWidth = (typeof WIDGET_WIDTHS)[number]

export interface RecentOptions {
  readonly user: string
  readonly count: number
}

export interface WidgetOptions extends RecentOptions {
  readonly theme: WidgetTheme
  readonly width: WidgetWidth
}

export const WIDGET_DEFAULTS = { count: 10, theme: 'dark', width: 600 } as const

export const WIDGET_LIMITS = {
  minCount: 1,
  maxCount: 20,
  maxUserLength: 64,
  maxUrlLength: 2048,
  maxImageBytes: 2_097_152,
  maxDataBytes: 65_536,
  maxTrackFieldBytes: 4_096,
} as const

export const IMAGE_GEOMETRY = {
  padding: 16,
  headerHeight: 56,
  currentTrackHeight: 80,
  historyHeadingHeight: 24,
  rowHeight: 60,
  footerHeight: 48,
  pngScale: 2,
} as const

export const POLLING_POLICY = {
  intervalMs: 30_000,
  requestTimeoutMs: 15_000,
  backoffMs: [30_000, 60_000, 120_000, 300_000],
} as const

export class InvalidRequestError extends Error {
  readonly code = 'INVALID_REQUEST'

  constructor(
    message: string,
    readonly status: 400 | 414 = 400,
  ) {
    super(message)
    this.name = 'InvalidRequestError'
  }
}

const recentKeys = new Set(['user', 'count'])
const widgetKeys = new Set([...recentKeys, 'theme', 'width'])

function parseQuery(
  requestUrl: string,
  allowedKeys: ReadonlySet<string>,
): URLSearchParams {
  if (requestUrl.length > WIDGET_LIMITS.maxUrlLength) {
    throw new InvalidRequestError(
      'The request URL exceeds 2048 characters.',
      414,
    )
  }
  if (/[\s\\]/u.test(requestUrl) || requestUrl.includes('#')) {
    throw new InvalidRequestError(
      'The request URL contains invalid characters.',
    )
  }

  let url: URL
  try {
    url = new URL(requestUrl, 'https://request.invalid')
  } catch {
    throw new InvalidRequestError('The request URL is invalid.')
  }

  const seen = new Set<string>()
  for (const key of url.searchParams.keys()) {
    if (!allowedKeys.has(key)) {
      throw new InvalidRequestError(
        'The request contains an unsupported query parameter.',
      )
    }
    if (seen.has(key)) {
      throw new InvalidRequestError('Query parameters must not be repeated.')
    }
    seen.add(key)
  }
  return url.searchParams
}

function parseRecent(query: URLSearchParams): RecentOptions {
  const user = query.get('user')
  if (
    user === null ||
    user.length < 1 ||
    user.length > WIDGET_LIMITS.maxUserLength ||
    /[^A-Za-z0-9_-]/u.test(user)
  ) {
    throw new InvalidRequestError(
      'user must contain 1-64 ASCII letters, digits, underscores or hyphens.',
    )
  }

  const rawCount = query.get('count')
  let count: number = WIDGET_DEFAULTS.count
  if (rawCount !== null) {
    if (rawCount === '' || /[^0-9]/u.test(rawCount)) {
      throw new InvalidRequestError(
        'count must be a decimal integer from 1 to 20.',
      )
    }
    count = Number(rawCount)
    if (
      !Number.isInteger(count) ||
      count < WIDGET_LIMITS.minCount ||
      count > WIDGET_LIMITS.maxCount
    ) {
      throw new InvalidRequestError(
        'count must be a decimal integer from 1 to 20.',
      )
    }
  }
  return { user, count }
}

/** Use the original request URL, before parsing can discard length or duplicate-key information. */
export function parseRecentOptions(requestUrl: string): RecentOptions {
  return parseRecent(parseQuery(requestUrl, recentKeys))
}

export function parseWidgetOptions(requestUrl: string): WidgetOptions {
  const query = parseQuery(requestUrl, widgetKeys)
  const recent = parseRecent(query)
  const theme = query.get('theme') ?? WIDGET_DEFAULTS.theme
  if (theme !== 'dark' && theme !== 'light') {
    throw new InvalidRequestError('theme must be dark or light.')
  }
  const rawWidth = query.get('width') ?? String(WIDGET_DEFAULTS.width)
  const width = WIDGET_WIDTHS.find(
    (candidate) => String(candidate) === rawWidth,
  )
  if (width === undefined) {
    throw new InvalidRequestError('width must be 320, 480, 600 or 800.')
  }
  return { ...recent, theme, width }
}
