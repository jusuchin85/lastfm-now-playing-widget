import { Buffer } from 'node:buffer'
import { WIDGET_LIMITS } from './shared/options.js'

export const LASTFM_REQUEST = {
  url: 'https://ws.audioscrobbler.com/2.0/',
  method: 'user.getrecenttracks',
  format: 'json',
  extended: '0',
  page: '1',
  limit: WIDGET_LIMITS.maxCount + 1,
} as const

export const SERVICE_LIMITS = {
  lastfmTimeoutMs: 4_000,
  maxUpstreamBytes: 1_048_576,
  maxSnapshotBytes: 32_768,
  maxTrackFieldBytes: WIDGET_LIMITS.maxTrackFieldBytes,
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
} as const

export type EnvironmentVariables = Readonly<Record<string, string | undefined>>

export interface AppConfig {
  readonly serviceEnabled: boolean
  readonly lastfmApiKey: string
  readonly redisRestUrl: string
  readonly redisRestToken: string
  readonly rateLimitSalt: string
  readonly cacheNamespace: string
  readonly publicBaseUrl: string
}

type Setting =
  | 'SERVICE_ENABLED'
  | 'LASTFM_API_KEY'
  | 'UPSTASH_REDIS_REST_URL'
  | 'UPSTASH_REDIS_REST_TOKEN'
  | 'RATE_LIMIT_SALT'
  | 'CACHE_NAMESPACE'
  | 'PUBLIC_BASE_URL'

export class ConfigurationError extends Error {
  constructor(
    readonly setting: Setting,
    requirement: string,
  ) {
    super(`Invalid ${setting}: ${requirement}`)
    this.name = 'ConfigurationError'
  }
}

function required(env: EnvironmentVariables, setting: Setting): string {
  const value = env[setting]
  if (value === undefined || value.trim() === '') {
    throw new ConfigurationError(setting, 'a non-empty value is required.')
  }
  return value
}

function parseUrl(setting: Setting, value: string): URL {
  if (/[\s\\]/u.test(value)) {
    throw new ConfigurationError(
      setting,
      'an absolute URL without whitespace is required.',
    )
  }
  try {
    return new URL(value)
  } catch {
    throw new ConfigurationError(setting, 'a valid absolute URL is required.')
  }
}

function parsePublicOrigin(env: EnvironmentVariables): string {
  const setting = 'PUBLIC_BASE_URL'
  const value = required(env, setting)
  const url = parseUrl(setting, value)
  if (
    !/^[a-z][a-z0-9+.-]*:\/\/[^/?#]+\/?$/iu.test(value) ||
    value.includes('@') ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new ConfigurationError(
      setting,
      'an origin without credentials, path, query or fragment is required.',
    )
  }

  const localDevelopment =
    env.VERCEL !== '1' &&
    ((env.NODE_ENV === 'development' &&
      url.origin === 'http://127.0.0.1:3000') ||
      (env.NODE_ENV === 'test' && url.origin === 'http://127.0.0.1:3100'))
  if (url.protocol !== 'https:' && !localDevelopment) {
    throw new ConfigurationError(
      setting,
      'HTTPS is required outside the designated local environment.',
    )
  }
  return url.origin
}

export function loadConfig(env: EnvironmentVariables = process.env): AppConfig {
  const enabled = env.SERVICE_ENABLED ?? 'false'
  if (enabled !== 'true' && enabled !== 'false') {
    throw new ConfigurationError(
      'SERVICE_ENABLED',
      'use exactly true or false.',
    )
  }

  const lastfmApiKey = required(env, 'LASTFM_API_KEY')
  const redisValue = required(env, 'UPSTASH_REDIS_REST_URL')
  const redisUrl = parseUrl('UPSTASH_REDIS_REST_URL', redisValue)
  if (
    redisUrl.protocol !== 'https:' ||
    redisValue.includes('@') ||
    redisValue.includes('#') ||
    redisUrl.username !== '' ||
    redisUrl.password !== ''
  ) {
    throw new ConfigurationError(
      'UPSTASH_REDIS_REST_URL',
      'HTTPS without URL credentials or a fragment is required.',
    )
  }
  const redisRestToken = required(env, 'UPSTASH_REDIS_REST_TOKEN')
  const rateLimitSalt = required(env, 'RATE_LIMIT_SALT')
  if (Buffer.byteLength(rateLimitSalt, 'utf8') < SERVICE_LIMITS.minSaltBytes) {
    throw new ConfigurationError(
      'RATE_LIMIT_SALT',
      'at least 32 bytes are required.',
    )
  }
  const cacheNamespace = required(env, 'CACHE_NAMESPACE')
  if (cacheNamespace.length > 64 || /[^a-z0-9_-]/u.test(cacheNamespace)) {
    throw new ConfigurationError(
      'CACHE_NAMESPACE',
      'use 1-64 lowercase ASCII letters, digits, underscores or hyphens.',
    )
  }

  return {
    serviceEnabled: enabled === 'true',
    lastfmApiKey,
    redisRestUrl: redisUrl.href,
    redisRestToken,
    rateLimitSalt,
    cacheNamespace,
    publicBaseUrl: parsePublicOrigin(env),
  }
}
