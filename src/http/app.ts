import { randomUUID } from 'node:crypto'
import type { Express, NextFunction, Request, Response } from 'express'
import { assertImageSize } from '../render/common.js'
import { renderConfiguratorPage } from '../render/configurator.js'
import { renderEmbedPage } from '../render/html.js'
import { renderPng } from '../render/png.js'
import { renderSvg } from '../render/svg.js'
import { ServiceError } from '../service/errors.js'
import { getWidgetData, type RecentDependencies } from '../service/recent.js'
import { reportDiagnostic, systemClock } from '../service/runtime.js'
import type { WidgetData } from '../shared/model.js'
import {
  InvalidRequestError,
  parseRecentOptions,
  parseWidgetOptions,
  WIDGET_LIMITS,
  type WidgetOptions,
} from '../shared/options.js'
import { deriveDisplayState } from '../shared/presentation.js'
import { HttpError, publicFailure, sendWidgetError } from './errors.js'
import {
  applyImageCaching,
  applyResponseHeaders,
  matchesEtag,
  sendBody,
} from './headers.js'

export interface HttpDependencies extends RecentDependencies {
  readonly renderers?: Partial<{
    svg: typeof renderSvg
    png: typeof renderPng
    html: typeof renderEmbedPage
  }>
}

const routes = [
  '/',
  '/health',
  '/api/recent',
  '/widget.svg',
  '/widget.png',
  '/embed',
]

function atTime(data: WidgetData, now: number): WidgetData {
  const display = deriveDisplayState(data, now)
  if (display.state === 'unavailable') {
    throw new ServiceError('upstream_transient')
  }
  return display.state === 'stale'
    ? {
        ...data,
        state: 'stale',
        nowPlaying: null,
        lastSeenPlaying: display.lastSeenPlaying,
        warning: display.warning,
      }
    : data
}

export function configureApp(
  app: Express,
  dependencies: HttpDependencies | null,
): Express {
  app.disable('x-powered-by')
  app.disable('etag')
  app.set('trust proxy', false)
  const clock = dependencies?.clock ?? systemClock
  const reporter = dependencies?.report ?? reportDiagnostic
  const renderers = {
    svg: renderSvg,
    png: renderPng,
    html: renderEmbedPage,
    ...dependencies?.renderers,
  }

  app.use(async (request, response) => {
    const path = request.originalUrl.split('?')[0] ?? ''
    const requestId = randomUUID()
    const startedAt = clock.now()
    const report: typeof reporter = (diagnostic) =>
      reporter({ ...diagnostic, requestId })
    let options: WidgetOptions | undefined
    applyResponseHeaders(response, path === '/embed')
    try {
      if (request.originalUrl.length > WIDGET_LIMITS.maxUrlLength) {
        throw new InvalidRequestError(
          'The request URL exceeds 2048 characters.',
          414,
        )
      }
      if (!routes.includes(path)) {
        throw new HttpError('not_found')
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        throw new HttpError('method_not_allowed')
      }
      if (path === '/') {
        sendBody(
          request,
          response,
          200,
          renderConfiguratorPage(dependencies?.config ?? null),
          'text/html; charset=utf-8',
        )
        return
      }
      if (
        path === '/embed' ||
        path === '/widget.svg' ||
        path === '/widget.png'
      ) {
        options = parseWidgetOptions(request.originalUrl)
      } else if (path === '/api/recent') {
        parseRecentOptions(request.originalUrl)
      }
      if (dependencies === null) {
        throw new ServiceError('operator')
      }
      if (path === '/health') {
        if (!dependencies.config.serviceEnabled) {
          throw new ServiceError('maintenance')
        }
        sendBody(
          request,
          response,
          200,
          '{"status":"ready"}',
          'application/json; charset=utf-8',
        )
        return
      }
      const remoteAddress = request.socket.remoteAddress
      const forwardedFor = request.headers['x-vercel-forwarded-for']
      const result = await getWidgetData(
        {
          url: request.originalUrl,
          kind: path === '/api/recent' ? 'recent' : 'widget',
          client: {
            ...(remoteAddress === undefined ? {} : { remoteAddress }),
            ...(forwardedFor === undefined ? {} : { forwardedFor }),
          },
        },
        { ...dependencies, report },
      )
      let now = clock.now()
      let data = atTime(result.data, now)
      const encode = () => {
        if (path === '/api/recent') {
          return JSON.stringify(data)
        }
        if (options === undefined) {
          throw new ServiceError('internal')
        }
        const renderDependencies = { now, report }
        if (path === '/widget.svg')
          return renderers.svg(data, options, renderDependencies)
        if (path === '/widget.png')
          return renderers.png(data, options, renderDependencies)
        return renderers.html(data, options, renderDependencies)
      }
      let body = encode()
      now = clock.now()
      const reclassified = atTime(data, now)
      if (reclassified.state !== data.state) {
        data = reclassified
        body = encode()
        now = clock.now()
        atTime(data, now)
      }
      const image = path === '/widget.svg' || path === '/widget.png'
      if (image) {
        assertImageSize(body)
        const etag = applyImageCaching(
          response,
          data,
          result.cacheable,
          now,
          body,
        )
        if (
          etag !== null &&
          matchesEtag(request.headers['if-none-match'], etag)
        ) {
          response.statusCode = 304
          response.end()
          return
        }
      }
      const contentType =
        path === '/widget.svg'
          ? 'image/svg+xml; charset=utf-8'
          : path === '/widget.png'
            ? 'image/png'
            : path === '/embed'
              ? 'text/html; charset=utf-8'
              : 'application/json; charset=utf-8'
      sendBody(request, response, 200, body, contentType)
    } catch (error) {
      report({
        event: 'HTTP_FAILED',
        durationMs: Math.max(0, clock.now() - startedAt),
      })
      sendWidgetError(request, response, error, options, {
        now: clock.now(),
        report,
      })
    }
  })
  app.use(
    (
      _error: unknown,
      request: Request,
      response: Response,
      _next: NextFunction,
    ) => {
      reportDiagnostic({ event: 'HTTP_FAILED' })
      if (response.headersSent) {
        response.destroy()
        return
      }
      const embed = request.originalUrl.split('?')[0] === '/embed'
      applyResponseHeaders(response, embed)
      const failure = publicFailure(new ServiceError('internal'))
      const body = embed
        ? '<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>Listening data unavailable</title></head><body><main><h1>Listening data unavailable</h1><p>The widget encountered an unexpected error.</p></main></body></html>'
        : JSON.stringify({ error: failure.error })
      sendBody(
        request,
        response,
        500,
        body,
        embed ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
      )
    },
  )
  return app
}
