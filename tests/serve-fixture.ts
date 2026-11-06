import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { configureApp } from '../src/http/app.js'
import { applyResponseHeaders } from '../src/http/headers.js'
import { normaliseRecentTracks } from '../src/lastfm/normalise.js'
import { ServiceError } from '../src/service/errors.js'
import { snapshotKeys } from '../src/service/recent.js'
import type { Snapshot } from '../src/shared/model.js'
import type {
  SnapshotStore,
  WindowGuard,
  WindowResult,
} from '../src/storage/types.js'
import { getLastfmFixture } from './fixtures/lastfm.js'
import { FakeClock, FIXED_TIME } from './helpers/fake-clock.js'
import { FakeStore } from './helpers/fake-store.js'
import { serviceConfig } from './helpers/service-fixture.js'

const origin = 'http://127.0.0.1:3100'
const fixedTimeMs = Date.parse(FIXED_TIME)

globalThis.fetch = () => {
  throw new Error('Outbound network access is disabled in the fixture server.')
}

execFileSync(
  process.execPath,
  [
    fileURLToPath(
      new URL('../node_modules/typescript/bin/tsc', import.meta.url),
    ),
    '-p',
    fileURLToPath(new URL('../tsconfig.browser.json', import.meta.url)),
  ],
  { stdio: 'inherit' },
)

const clock = new FakeClock(FIXED_TIME)
const config = serviceConfig({ publicBaseUrl: origin })
const baseStore = new FakeStore(clock)
const staleSnapshotKey = snapshotKeys('stale', config).snapshot
const staleBase = normaliseRecentTracks(
  getLastfmFixture('playing'),
  'stale',
  fixedTimeMs - 60_000,
)
const staleSnapshot: Snapshot = {
  ...staleBase,
  fetchedAt: new Date(fixedTimeMs - 60_000).toISOString(),
  freshUntil: new Date(fixedTimeMs - 30_000).toISOString(),
  expiresAt: new Date(fixedTimeMs + 240_000).toISOString(),
  cacheable: true,
}

const store: SnapshotStore = {
  async getSnapshot(key, signal) {
    if (key === staleSnapshotKey) {
      signal?.throwIfAborted()
      return structuredClone(staleSnapshot)
    }
    return baseStore.getSnapshot(key, signal)
  },
  acquireRefreshLock: (key, token, leaseMs) =>
    baseStore.acquireRefreshLock(key, token, leaseMs),
  releaseRefreshLock: (key, token) => baseStore.releaseRefreshLock(key, token),
  publishSnapshotIfOwner: (lockKey, token, snapshotKey, snapshot) =>
    baseStore.publishSnapshotIfOwner(lockKey, token, snapshotKey, snapshot),
  deleteSnapshotIfOwner: (lockKey, token, snapshotKey) =>
    baseStore.deleteSnapshotIfOwner(lockKey, token, snapshotKey),
  async consumeWindow(
    key: string,
    requestId: string,
    limit: number,
    windowMs: number,
    ttlMs: number,
    guard?: WindowGuard,
  ): Promise<WindowResult> {
    if (guard?.lock !== undefined) {
      return baseStore.consumeWindow(
        `${key}:${requestId}`,
        requestId,
        limit,
        windowMs,
        ttlMs,
        guard,
      )
    }
    return new FakeStore(clock).consumeWindow(
      key,
      requestId,
      limit,
      windowMs,
      ttlMs,
    )
  },
  getCooldown: (key) => baseStore.getCooldown(key),
  async setCooldown() {
    // Keep synthetic error fixtures repeatable across parallel browser workers.
  },
}

function fixtureForUser(user: string): Snapshot {
  switch (user) {
    case 'unavailable':
      throw new ServiceError('upstream_transient', 45_000)
    case 'stale':
      throw new ServiceError('upstream_transient')
    case 'idle':
      return normaliseRecentTracks(getLastfmFixture('idle'), user, clock.now())
    case 'empty':
      return normaliseRecentTracks(getLastfmFixture('empty'), user, clock.now())
    case 'unicode':
      return normaliseRecentTracks(
        getLastfmFixture('unicode'),
        user,
        clock.now(),
      )
    case 'long-text':
      return normaliseRecentTracks(
        getLastfmFixture('longText'),
        user,
        clock.now(),
      )
    case 'unsafe-link': {
      const raw = getLastfmFixture('playing')
      if (
        Array.isArray(raw.recenttracks.track) &&
        raw.recenttracks.track[0] !== undefined
      ) {
        raw.recenttracks.track[0].url = 'http://untrusted.example/track'
      }
      return normaliseRecentTracks(raw, user, clock.now())
    }
    default:
      return normaliseRecentTracks(
        getLastfmFixture('playing'),
        user,
        clock.now(),
      )
  }
}

const serverApp = express()
serverApp.disable('x-powered-by')
serverApp.use((_request, response, next) => {
  applyResponseHeaders(response)
  response.setHeader('Cache-Control', 'public, max-age=0, must-revalidate')
  next()
})
serverApp.use(
  express.static(fileURLToPath(new URL('../public/', import.meta.url)), {
    index: false,
    dotfiles: 'deny',
    redirect: false,
    etag: false,
    lastModified: false,
  }),
)
serverApp.use(
  configureApp(express(), {
    config,
    clock,
    store,
    isVercel: false,
    report: () => {},
    provider: async (user) => fixtureForUser(user),
  }),
)

const server = serverApp.listen(3100, '127.0.0.1', () => {
  console.info(`Fixture widget server: ${origin}`)
})

server.on('error', () => {
  console.error('{"event":"FIXTURE_LISTEN_FAILED"}')
  process.exitCode = 1
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.closeAllConnections()
    server.close(() => process.exit(0))
  })
}
