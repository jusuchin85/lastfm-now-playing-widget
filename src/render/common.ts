import { Buffer } from 'node:buffer'
import { ServiceError } from '../service/errors.js'
import { type Reporter, reportDiagnostic } from '../service/runtime.js'
import { lastfmProfileUrl } from '../shared/links.js'
import type { WidgetData } from '../shared/model.js'
import {
  parseWidgetOptions,
  WIDGET_LIMITS,
  type WidgetOptions,
} from '../shared/options.js'
import {
  deriveDisplayState,
  getCardDimensions,
  THEME_PALETTES,
} from '../shared/presentation.js'

export { assertRenderableText } from '../shared/markup.js'

export interface RenderDependencies {
  readonly now?: number
  readonly report?: Reporter
}

export function prepareRender(
  data: WidgetData | null,
  options: WidgetOptions,
  now: number,
) {
  const validated = parseWidgetOptions(
    `/?${new URLSearchParams({
      user: options.user,
      count: String(options.count),
      theme: options.theme,
      width: String(options.width),
    })}`,
  )
  if (
    data !== null &&
    (data.user !== validated.user ||
      data.requestedCount !== validated.count ||
      data.recentTracks.length > validated.count)
  ) {
    throw new RangeError(
      'The listening data does not match the requested widget.',
    )
  }
  return {
    options: validated,
    display: deriveDisplayState(data, now),
    dimensions: getCardDimensions(validated.count, validated.width),
    palette: THEME_PALETTES[validated.theme],
    profileUrl: lastfmProfileUrl(validated.user),
  }
}

export function renderOperation<T>(
  operation: () => T,
  report: Reporter = reportDiagnostic,
): T {
  try {
    return operation()
  } catch (error) {
    report({ event: 'RENDER_FAILED' })
    throw error instanceof ServiceError && error.kind === 'render_limit'
      ? error
      : new ServiceError('internal')
  }
}

export function assertImageSize(content: string | Uint8Array): void {
  const bytes =
    typeof content === 'string'
      ? Buffer.byteLength(content, 'utf8')
      : content.byteLength
  if (bytes > WIDGET_LIMITS.maxImageBytes) {
    throw new ServiceError('render_limit')
  }
}
