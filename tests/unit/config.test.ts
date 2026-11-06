import { describe, expect, it } from 'vitest'
import {
  ConfigurationError,
  type EnvironmentVariables,
  LASTFM_REQUEST,
  loadConfig,
  SERVICE_LIMITS,
} from '../../src/config.js'

function environment(
  overrides: EnvironmentVariables = {},
): EnvironmentVariables {
  return {
    LASTFM_API_KEY: 'synthetic-api-key',
    UPSTASH_REDIS_REST_URL: 'https://redis.example',
    UPSTASH_REDIS_REST_TOKEN: 'synthetic-redis-token',
    RATE_LIMIT_SALT: 'synthetic-salt-not-for-production!'.repeat(2),
    CACHE_NAMESPACE: 'fixture-v1',
    PUBLIC_BASE_URL: 'https://widget.example',
    ...overrides,
  }
}

describe('loadConfig', () => {
  it('loads injected configuration without reading files or calling a provider', () => {
    expect(loadConfig(environment())).toEqual({
      serviceEnabled: false,
      lastfmApiKey: 'synthetic-api-key',
      redisRestUrl: 'https://redis.example/',
      redisRestToken: 'synthetic-redis-token',
      rateLimitSalt: environment().RATE_LIMIT_SALT,
      cacheNamespace: 'fixture-v1',
      publicBaseUrl: 'https://widget.example',
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(['true', 'false'])('accepts SERVICE_ENABLED=%s', (value) => {
    expect(
      loadConfig(environment({ SERVICE_ENABLED: value })).serviceEnabled,
    ).toBe(value === 'true')
  })

  it.each(['', '1', '0', 'TRUE', 'False', ' true', 'false\n', 'yes'])(
    'rejects an invalid kill switch %j',
    (value) => {
      expect(() =>
        loadConfig(environment({ SERVICE_ENABLED: value })),
      ).toThrowError(expect.objectContaining({ setting: 'SERVICE_ENABLED' }))
    },
  )

  it.each([
    'LASTFM_API_KEY',
    'UPSTASH_REDIS_REST_URL',
    'UPSTASH_REDIS_REST_TOKEN',
    'RATE_LIMIT_SALT',
    'CACHE_NAMESPACE',
    'PUBLIC_BASE_URL',
  ])('requires %s even when service access is disabled', (setting) => {
    for (const value of [undefined, '', ' \t\n']) {
      expect(() => loadConfig(environment({ [setting]: value }))).toThrowError(
        expect.objectContaining({ name: 'ConfigurationError', setting }),
      )
    }
  })

  it('requires credentials without inventing a Last.fm key format', () => {
    const value = 'opaque-synthetic-value'
    expect(
      loadConfig(environment({ LASTFM_API_KEY: value })).lastfmApiKey,
    ).toBe(value)
  })

  it.each([
    'http://redis.example',
    'redis://redis.example',
    'not-a-url',
    '/relative',
  ])('rejects the insecure or malformed Redis URL %s', (url) => {
    expect(() =>
      loadConfig(environment({ UPSTASH_REDIS_REST_URL: url })),
    ).toThrowError(
      expect.objectContaining({ setting: 'UPSTASH_REDIS_REST_URL' }),
    )
  })

  it.each([
    'https://user:password@redis.example',
    'https://@redis.example',
    'https://redis.example#fragment',
    'https://redis.example#',
    ' https://redis.example',
    'https://red\nis.example',
    'https:\\\\redis.example',
  ])('rejects unsafe Redis URL components: %j', (url) => {
    expect(() =>
      loadConfig(environment({ UPSTASH_REDIS_REST_URL: url })),
    ).toThrowError(
      expect.objectContaining({ setting: 'UPSTASH_REDIS_REST_URL' }),
    )
  })

  it("checks the salt's byte-length boundary without claiming to measure randomness", () => {
    expect(() =>
      loadConfig(environment({ RATE_LIMIT_SALT: 'x'.repeat(31) })),
    ).toThrowError(expect.objectContaining({ setting: 'RATE_LIMIT_SALT' }))
    expect(
      loadConfig(environment({ RATE_LIMIT_SALT: 'x'.repeat(32) }))
        .rateLimitSalt,
    ).toHaveLength(32)
  })

  it.each([
    'Uppercase',
    'a'.repeat(65),
    'with space',
    'colon:key',
    'demo\n',
    'demo/other',
  ])('rejects namespace %j', (cacheNamespace) => {
    expect(() =>
      loadConfig(environment({ CACHE_NAMESPACE: cacheNamespace })),
    ).toThrowError(expect.objectContaining({ setting: 'CACHE_NAMESPACE' }))
  })

  it.each(['a', 'a'.repeat(64), 'preview_2026-10'])(
    'accepts namespace %s',
    (cacheNamespace) => {
      expect(
        loadConfig(environment({ CACHE_NAMESPACE: cacheNamespace }))
          .cacheNamespace,
      ).toBe(cacheNamespace)
    },
  )

  it.each([
    ['https://widget.example', 'https://widget.example'],
    ['https://widget.example/', 'https://widget.example'],
    ['HTTPS://WIDGET.EXAMPLE:443', 'https://widget.example'],
    ['https://widget.example:8443', 'https://widget.example:8443'],
  ])('normalises the valid public origin %s', (input, expected) => {
    expect(
      loadConfig(environment({ PUBLIC_BASE_URL: input })).publicBaseUrl,
    ).toBe(expected)
  })

  it.each([
    'https://user:password@widget.example',
    'https://@widget.example',
    'https://widget.example/path',
    'https://widget.example/path/..',
    'https://widget.example/.',
    'https://widget.example/?query=1',
    'https://widget.example?',
    'https://widget.example#fragment',
    'https://widget.example#',
    ' https://widget.example',
    'https://wid\nget.example',
    'https:\\\\widget.example',
    'https:widget.example',
    '/relative',
    'http://widget.example',
    'ftp://widget.example',
  ])('rejects a public value that is not an allowed origin: %j', (value) => {
    expect(() =>
      loadConfig(environment({ PUBLIC_BASE_URL: value })),
    ).toThrowError(expect.objectContaining({ setting: 'PUBLIC_BASE_URL' }))
  })

  it.each([
    ['development', 'http://127.0.0.1:3000'],
    ['test', 'http://127.0.0.1:3100'],
  ])(
    'permits the %s loopback origin only in that local environment',
    (mode, origin) => {
      expect(
        loadConfig(environment({ NODE_ENV: mode, PUBLIC_BASE_URL: origin }))
          .publicBaseUrl,
      ).toBe(origin)
      for (const nodeEnv of [undefined, 'production']) {
        expect(() =>
          loadConfig(
            environment({ NODE_ENV: nodeEnv, PUBLIC_BASE_URL: origin }),
          ),
        ).toThrowError(ConfigurationError)
      }
      expect(() =>
        loadConfig(
          environment({ NODE_ENV: mode, PUBLIC_BASE_URL: origin, VERCEL: '1' }),
        ),
      ).toThrowError(ConfigurationError)
    },
  )

  it.each([
    ['test', 'http://127.0.0.1:3000'],
    ['development', 'http://127.0.0.1:3100'],
    ['development', 'http://localhost:3000'],
    ['development', 'http://127.0.0.1:3001'],
  ])(
    'rejects cross-environment or unspecified loopback URLs: %s %s',
    (mode, origin) => {
      expect(() =>
        loadConfig(environment({ NODE_ENV: mode, PUBLIC_BASE_URL: origin })),
      ).toThrowError(ConfigurationError)
    },
  )

  it('reports the setting name without retaining a sensitive URL in the error', () => {
    const sensitive = 'https://operator:do-not-print-me@widget.example/path'
    try {
      loadConfig(environment({ PUBLIC_BASE_URL: sensitive }))
      expect.unreachable('A credential-bearing public origin must fail.')
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigurationError)
      expect(String(error)).toContain('PUBLIC_BASE_URL')
      expect(String(error)).not.toContain(sensitive)
      expect(String(error)).not.toContain('do-not-print-me')
      expect(JSON.stringify(error)).not.toContain('do-not-print-me')
      expect(error).not.toHaveProperty('cause')
    }
  })
})

it('defines the fixed provider and coordination contracts without credentials', () => {
  expect(LASTFM_REQUEST).toEqual({
    url: 'https://ws.audioscrobbler.com/2.0/',
    method: 'user.getrecenttracks',
    format: 'json',
    extended: '0',
    page: '1',
    limit: 21,
  })
  expect(SERVICE_LIMITS).toEqual({
    lastfmTimeoutMs: 4_000,
    maxUpstreamBytes: 1_048_576,
    maxSnapshotBytes: 32_768,
    maxTrackFieldBytes: 4_096,
    freshMs: 30_000,
    retentionMs: 300_000,
    lockLeaseMs: 8_000,
    contenderWaitMs: 4_500,
    contenderPollMs: 250,
    redisTimeoutMs: 1_000,
    upstreamAttempts: 60,
    clientRequests: 120,
    windowMs: 60_000,
    budgetTtlMs: 120_000,
    rateLimitCooldownMs: 60_000,
    transientCooldownMs: 10_000,
    minSaltBytes: 32,
  })
})
