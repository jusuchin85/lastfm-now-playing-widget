import type { Request, Response } from 'express'
import { ConfigurationError } from '../config.js'
import type { RenderDependencies } from '../render/common.js'
import { renderEmbedPage } from '../render/html.js'
import { ServiceError } from '../service/errors.js'
import { escapeHtml } from '../shared/markup.js'
import { InvalidRequestError, type WidgetOptions } from '../shared/options.js'
import { applyNoStore, sendBody } from './headers.js'

const routeFailures = {
  not_found: {
    code: 'NOT_FOUND',
    status: 404,
    message: 'The requested route does not exist.',
  },
  method_not_allowed: {
    code: 'METHOD_NOT_ALLOWED',
    status: 405,
    message: 'Use GET or HEAD for this route.',
  },
} as const

export class HttpError extends Error {
  readonly code
  readonly status

  constructor(kind: keyof typeof routeFailures) {
    const failure = routeFailures[kind]
    super(failure.message)
    this.name = 'HttpError'
    this.code = failure.code
    this.status = failure.status
  }
}

export function publicFailure(error: unknown) {
  const safe =
    error instanceof ServiceError ||
    error instanceof InvalidRequestError ||
    error instanceof HttpError
      ? error
      : new ServiceError(
          error instanceof ConfigurationError ? 'operator' : 'internal',
        )
  return {
    status: safe.status,
    error: {
      code: safe.code,
      message: safe.message,
      retryAfterSeconds:
        safe instanceof ServiceError ? safe.retryAfterSeconds : null,
    },
  }
}

export function sendWidgetError(
  request: Request,
  response: Response,
  error: unknown,
  options?: WidgetOptions,
  dependencies: RenderDependencies = {},
): void {
  const failure = publicFailure(error)
  applyNoStore(response)
  if (failure.error.retryAfterSeconds !== null) {
    response.setHeader('Retry-After', failure.error.retryAfterSeconds)
  }
  if (failure.status === 405) {
    response.setHeader('Allow', 'GET, HEAD')
  }
  if (request.originalUrl.split('?')[0] === '/embed') {
    const html =
      options === undefined
        ? `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Listening data unavailable</title><link rel="stylesheet" href="/widget.css"></head><body><main class="widget"><h1>Listening data unavailable</h1><p>${escapeHtml(failure.error.message)}</p></main></body></html>`
        : renderEmbedPage(null, options, {
            ...dependencies,
            ...(failure.error.retryAfterSeconds === null
              ? {}
              : { retryAfterSeconds: failure.error.retryAfterSeconds }),
          })
    sendBody(
      request,
      response,
      failure.status,
      html,
      'text/html; charset=utf-8',
    )
  } else {
    sendBody(
      request,
      response,
      failure.status,
      JSON.stringify({ error: failure.error }),
      'application/json; charset=utf-8',
    )
  }
}
