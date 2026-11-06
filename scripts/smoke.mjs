import { Buffer } from 'node:buffer'
import { pathToFileURL } from 'node:url'

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
])
const USERNAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const VALID_WIDGET_STATES = new Set(['playing', 'idle', 'empty', 'stale'])
const FORBIDDEN_MARKERS = [
  'api_key=',
  'LASTFM_API_KEY',
  'UPSTASH_REDIS_REST_TOKEN',
  'CLIENT_LIMIT_SECRET',
  'RATE_LIMIT_SALT',
  'RATE_LIMIT_SECRET',
]

function assertCondition(condition, message) {
  if (!condition) {
    throw new Error(message)
  }
}

export function validateSmokeConfig(env = process.env) {
  const rawBaseUrl = env.SMOKE_BASE_URL?.trim() ?? ''
  const username = env.SMOKE_LASTFM_USER?.trim() ?? ''
  const expectMaintenance = env.SMOKE_EXPECT_MAINTENANCE?.trim() === 'true'

  assertCondition(
    rawBaseUrl.length > 0,
    'Smoke check requires SMOKE_BASE_URL pointing at an approved HTTPS deployment.',
  )
  assertCondition(
    USERNAME_PATTERN.test(username),
    'Smoke check requires a valid SMOKE_LASTFM_USER (1-64 ASCII letters, digits, underscores or hyphens).',
  )

  let parsedUrl
  try {
    parsedUrl = new URL(rawBaseUrl)
  } catch {
    throw new Error('SMOKE_BASE_URL must be a valid URL origin.')
  }

  assertCondition(
    parsedUrl.username === '' &&
      parsedUrl.password === '' &&
      parsedUrl.pathname === '/' &&
      parsedUrl.search === '' &&
      parsedUrl.hash === '' &&
      !rawBaseUrl.endsWith('/'),
    'SMOKE_BASE_URL must be a bare origin without credentials, path, query, fragment or trailing slash.',
  )

  const isLoopback = LOOPBACK_HOSTS.has(parsedUrl.hostname)
  if (parsedUrl.protocol !== 'https:') {
    assertCondition(
      parsedUrl.protocol === 'http:' && isLoopback,
      'SMOKE_BASE_URL must use https: for all remote deployments.',
    )
  }

  const secretCandidates = [
    env.LASTFM_API_KEY?.trim(),
    env.UPSTASH_REDIS_REST_TOKEN?.trim(),
    env.CLIENT_LIMIT_SECRET?.trim(),
    env.RATE_LIMIT_SALT?.trim(),
    env.RATE_LIMIT_SECRET?.trim(),
  ].filter((value) => typeof value === 'string' && value.length >= 8)

  return {
    baseUrl: parsedUrl.origin,
    username,
    expectMaintenance,
    secretCandidates,
  }
}

function assertNoSecretLeakage(text, secretCandidates, label) {
  for (const marker of FORBIDDEN_MARKERS) {
    assertCondition(
      !text.includes(marker),
      `${label} leaked forbidden marker: ${marker}`,
    )
  }
  for (const secret of secretCandidates) {
    assertCondition(
      !text.includes(secret),
      `${label} leaked a configured secret value.`,
    )
  }
}

function readPngDimensions(bytes) {
  assertCondition(
    bytes.byteLength >= 33,
    'PNG response is shorter than a valid PNG header.',
  )
  assertCondition(
    bytes.subarray(0, 8).equals(PNG_SIGNATURE),
    'PNG response does not start with the 8-byte PNG signature.',
  )
  const ihdrType = bytes.subarray(12, 16).toString('ascii')
  assertCondition(ihdrType === 'IHDR', 'PNG response first chunk is not IHDR.')
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  }
}

async function fetchChecked(fetchImpl, url, init = {}) {
  const response = await fetchImpl(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  })
  const arrayBuffer = await response.arrayBuffer()
  const bytes = Buffer.from(arrayBuffer)
  return {
    status: response.status,
    headers: response.headers,
    bytes,
    text: () => bytes.toString('utf8'),
  }
}

export async function runSmokeChecks(
  env = process.env,
  fetchImpl = globalThis.fetch,
) {
  const { baseUrl, username, expectMaintenance, secretCandidates } =
    validateSmokeConfig(env)
  const encodedUser = encodeURIComponent(username)
  const recentQuery10 = `user=${encodedUser}&count=10`
  const recentQuery5 = `user=${encodedUser}&count=5`
  const widgetQuery600 = `user=${encodedUser}&count=10&theme=dark&width=600`
  const request = (url, init) => fetchChecked(fetchImpl, url, init)

  const homeGet = await request(`${baseUrl}/`)
  assertCondition(
    homeGet.status === 200,
    `Expected GET / to return 200, received ${homeGet.status}`,
  )
  assertCondition(
    (homeGet.headers.get('content-type') ?? '').includes('text/html'),
    'Expected GET / to return text/html.',
  )
  assertCondition(
    (homeGet.headers.get('content-security-policy') ?? '').includes(
      "frame-ancestors 'none'",
    ),
    "Expected GET / CSP to include frame-ancestors 'none'.",
  )
  assertCondition(
    homeGet.headers.get('x-content-type-options') === 'nosniff',
    'Expected GET / to set X-Content-Type-Options: nosniff.',
  )
  const homeHtml = homeGet.text()
  assertNoSecretLeakage(homeHtml, secretCandidates, 'GET /')

  const homeHead = await request(`${baseUrl}/`, { method: 'HEAD' })
  assertCondition(
    homeHead.status === 200 && homeHead.bytes.byteLength === 0,
    'Expected HEAD / to return 200 with an empty body.',
  )

  for (const assetPath of [
    '/site.css',
    '/widget.css',
    '/assets/browser/configurator.js',
    '/assets/browser/embed.js',
  ]) {
    const assetRes = await request(`${baseUrl}${assetPath}`)
    assertCondition(
      assetRes.status === 200,
      `Expected static asset ${assetPath} to return 200, received ${assetRes.status}.`,
    )
    const assetText = assetRes.text()
    assertCondition(
      assetText.length > 0,
      `Static asset ${assetPath} was empty.`,
    )
    assertNoSecretLeakage(assetText, secretCandidates, assetPath)
  }

  if (expectMaintenance) {
    assertCondition(
      homeGet.headers.get('cache-control') === 'no-store',
      'Expected GET / in maintenance mode to return Cache-Control: no-store.',
    )
    assertCondition(
      homeHtml.includes('data-service-enabled="false"') &&
        homeHtml.includes(
          'The listening service is unavailable. Widget generation is temporarily disabled.',
        ),
      'Expected GET / in maintenance mode to explain maintenance.',
    )

    for (const route of [
      '/health',
      `/api/recent?${recentQuery10}`,
      `/widget.svg?${widgetQuery600}`,
      `/widget.png?${widgetQuery600}`,
    ]) {
      const res = await request(`${baseUrl}${route}`)
      assertCondition(
        res.status === 503,
        `Expected ${route} in maintenance mode to return 503, received ${res.status}.`,
      )
      assertCondition(
        res.headers.get('cache-control') === 'no-store',
        `Expected ${route} in maintenance mode to return Cache-Control: no-store.`,
      )
      const body = JSON.parse(res.text())
      assertCondition(
        body?.error?.code === 'SERVICE_UNAVAILABLE',
        `Expected ${route} in maintenance mode to return SERVICE_UNAVAILABLE JSON error.`,
      )
    }

    const embedMaintRes = await request(`${baseUrl}/embed?${widgetQuery600}`)
    assertCondition(
      embedMaintRes.status === 503 &&
        embedMaintRes.headers.get('cache-control') === 'no-store' &&
        embedMaintRes.text().includes('data-state="unavailable"'),
      'Expected /embed in maintenance mode to return 503 unavailable HTML with Cache-Control: no-store.',
    )

    return {
      event: 'SMOKE_PASSED',
      mode: 'maintenance',
      checkedRoutes: [
        '/',
        '/health',
        '/api/recent',
        '/widget.svg',
        '/widget.png',
        '/embed',
      ],
    }
  }

  const healthGet = await request(`${baseUrl}/health`)
  assertCondition(
    healthGet.status === 200,
    `Expected GET /health to return 200, received ${healthGet.status}.`,
  )
  assertCondition(
    healthGet.headers.get('cache-control') === 'no-store',
    'Expected GET /health to set Cache-Control: no-store.',
  )
  const healthJson = JSON.parse(healthGet.text())
  assertCondition(
    healthJson?.status === 'ready',
    "Expected GET /health to return { status: 'ready' }.",
  )

  const methodRes = await request(`${baseUrl}/api/recent?${recentQuery10}`, {
    method: 'POST',
  })
  assertCondition(
    methodRes.status === 405 && methodRes.headers.get('allow') === 'GET, HEAD',
    'Expected POST /api/recent to return 405 with Allow: GET, HEAD.',
  )

  const invalidImageRes = await request(
    `${baseUrl}/widget.png?user=bad!user&count=10&theme=dark&width=600`,
  )
  assertCondition(
    invalidImageRes.status === 400 &&
      (invalidImageRes.headers.get('content-type') ?? '').includes(
        'application/json',
      ),
    'Expected invalid /widget.png query to return 400 JSON rather than a 200 image.',
  )

  const recentGet = await request(`${baseUrl}/api/recent?${recentQuery10}`)
  assertCondition(
    recentGet.status === 200,
    `Expected GET /api/recent to return 200, received ${recentGet.status}.`,
  )
  assertCondition(
    (recentGet.headers.get('content-type') ?? '').includes('application/json'),
    'Expected GET /api/recent to return application/json.',
  )
  assertCondition(
    recentGet.headers.get('cache-control') === 'no-store',
    'Expected GET /api/recent to set Cache-Control: no-store.',
  )
  const recentText = recentGet.text()
  assertNoSecretLeakage(recentText, secretCandidates, 'GET /api/recent')
  const recentData = JSON.parse(recentText)
  assertCondition(
    typeof recentData?.user === 'string' &&
      VALID_WIDGET_STATES.has(recentData?.state) &&
      typeof recentData?.fetchedAt === 'string' &&
      typeof recentData?.freshUntil === 'string' &&
      typeof recentData?.expiresAt === 'string' &&
      recentData?.requestedCount === 10 &&
      Array.isArray(recentData?.recentTracks) &&
      recentData.recentTracks.length <= 10,
    'GET /api/recent payload did not match the WidgetData contract.',
  )

  const svgGet = await request(`${baseUrl}/widget.svg?${widgetQuery600}`)
  assertCondition(
    svgGet.status === 200,
    `Expected GET /widget.svg to return 200, received ${svgGet.status}.`,
  )
  assertCondition(
    (svgGet.headers.get('content-type') ?? '').includes('image/svg+xml'),
    'Expected GET /widget.svg to return image/svg+xml.',
  )
  assertCondition(
    svgGet.bytes.byteLength > 0 && svgGet.bytes.byteLength <= 2_097_152,
    'Expected GET /widget.svg byte size to stay within 2 MiB.',
  )
  const svgText = svgGet.text()
  assertNoSecretLeakage(svgText, secretCandidates, 'GET /widget.svg')
  assertCondition(
    svgText.startsWith('<svg') &&
      svgText.includes('viewBox="0 0 600 840"') &&
      svgText.includes('id="widget-title"') &&
      svgText.includes('id="widget-description"') &&
      svgText.includes('Data from Last.fm.') &&
      svgText.includes('Checked ') &&
      !svgText.includes('<script') &&
      !svgText.includes('<foreignObject') &&
      !/<image\b(?![^>]*\bhref="data:image\/(?:png|jpeg|gif);base64,[A-Za-z0-9+/]+=*")/u.test(
        svgText,
      ),
    'GET /widget.svg did not satisfy self-contained SVG structure and safety invariants.',
  )

  const svgEtag = svgGet.headers.get('etag')
  if (recentData.state !== 'stale' && svgEtag) {
    const conditionalRes = await request(
      `${baseUrl}/widget.svg?${widgetQuery600}`,
      {
        headers: { 'If-None-Match': svgEtag },
      },
    )
    assertCondition(
      conditionalRes.status === 304 || conditionalRes.status === 200,
      `Expected conditional GET /widget.svg to return 304 or 200, received ${conditionalRes.status}.`,
    )
  }

  const svgHead = await request(`${baseUrl}/widget.svg?${widgetQuery600}`, {
    method: 'HEAD',
  })
  assertCondition(
    svgHead.status === 200 && svgHead.bytes.byteLength === 0,
    'Expected HEAD /widget.svg to return 200 with an empty body.',
  )

  const pngGet = await request(`${baseUrl}/widget.png?${widgetQuery600}`)
  assertCondition(
    pngGet.status === 200,
    `Expected GET /widget.png to return 200, received ${pngGet.status}.`,
  )
  assertCondition(
    (pngGet.headers.get('content-type') ?? '').includes('image/png'),
    'Expected GET /widget.png to return image/png.',
  )
  assertCondition(
    pngGet.bytes.byteLength > 1024 && pngGet.bytes.byteLength <= 2_097_152,
    'Expected GET /widget.png byte size to be between 1 KiB and 2 MiB.',
  )
  const pngDimensions = readPngDimensions(pngGet.bytes)
  assertCondition(
    pngDimensions.width === 1200 && pngDimensions.height === 1680,
    `Expected 2x PNG dimensions 1200x1680 for width=600&count=10, received ${pngDimensions.width}x${pngDimensions.height}.`,
  )

  const pngHead = await request(`${baseUrl}/widget.png?${widgetQuery600}`, {
    method: 'HEAD',
  })
  assertCondition(
    pngHead.status === 200 && pngHead.bytes.byteLength === 0,
    'Expected HEAD /widget.png to return 200 with an empty body.',
  )

  const embedGet = await request(`${baseUrl}/embed?${widgetQuery600}`)
  assertCondition(
    embedGet.status === 200,
    `Expected GET /embed to return 200, received ${embedGet.status}.`,
  )
  assertCondition(
    (embedGet.headers.get('content-type') ?? '').includes('text/html'),
    'Expected GET /embed to return text/html.',
  )
  assertCondition(
    (embedGet.headers.get('content-security-policy') ?? '').includes(
      'frame-ancestors *',
    ) && embedGet.headers.get('x-frame-options') === null,
    'Expected GET /embed to allow cross-origin framing without X-Frame-Options.',
  )
  const embedHtml = embedGet.text()
  assertNoSecretLeakage(embedHtml, secretCandidates, 'GET /embed')
  assertCondition(
    embedHtml.includes('id="lastfm-widget"') &&
      embedHtml.includes('id="widget-data"') &&
      embedHtml.includes('Last.fm') &&
      embedHtml.includes('Checked '),
    'Expected GET /embed to contain readable initial HTML, attribution and check timestamp.',
  )

  const secondRecentGet = await request(`${baseUrl}/api/recent?${recentQuery5}`)
  assertCondition(
    secondRecentGet.status === 200,
    `Expected secondary GET /api/recent to return 200, received ${secondRecentGet.status}.`,
  )
  const secondRecentData = JSON.parse(secondRecentGet.text())
  const cacheSharedPreservedFetchedAt =
    recentData.state !== 'stale' &&
    secondRecentData.fetchedAt === recentData.fetchedAt

  return {
    event: 'SMOKE_PASSED',
    mode: 'active',
    checkedRoutes: [
      '/',
      '/health',
      '/api/recent',
      '/widget.svg',
      '/widget.png',
      '/embed',
    ],
    pngDimensions,
    svgBytes: svgGet.bytes.byteLength,
    pngBytes: pngGet.bytes.byteLength,
    cacheSharedPreservedFetchedAt,
  }
}

const isMainModule =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href

if (isMainModule) {
  runSmokeChecks()
    .then((summary) => {
      process.stdout.write(`${JSON.stringify(summary)}\n`)
    })
    .catch((error) => {
      process.stderr.write(
        `${JSON.stringify({
          event: 'SMOKE_FAILED',
          message: error instanceof Error ? error.message : String(error),
        })}\n`,
      )
      process.exitCode = 1
    })
}
