import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import express from 'express'
import { expect, it } from 'vitest'
import { runSmokeChecks, validateSmokeConfig } from '../../scripts/smoke.mjs'
import { configureApp } from '../../src/http/app.js'
import { applyResponseHeaders } from '../../src/http/headers.js'
import { FakeClock } from '../helpers/fake-clock.js'
import { FakeStore } from '../helpers/fake-store.js'
import { requestApp } from '../helpers/http-fixture.js'
import { serviceConfig, syntheticSnapshot } from '../helpers/service-fixture.js'
import { requireRedisTestCredentials } from '../redis/harness.js'

const execute = promisify(execFile)

it('rejects browser imports of server source and server dependencies before emission', async () => {
  const cacheDirectory = fileURLToPath(
    new URL('../../node_modules/.cache/', import.meta.url),
  )
  await mkdir(cacheDirectory, { recursive: true })
  const directory = await mkdtemp(
    join(cacheDirectory, 'lastfm-widget-boundary-'),
  )
  try {
    await mkdir(join(directory, 'src/browser'), { recursive: true })
    await mkdir(join(directory, 'src/shared'), { recursive: true })
    const config = {
      extends: fileURLToPath(
        new URL('../../tsconfig.browser.json', import.meta.url),
      ),
      compilerOptions: {
        rootDir: './src',
        outDir: './output',
        tsBuildInfoFile: './cache/browser.tsbuildinfo',
      },
      include: ['src/browser/**/*.ts', 'src/shared/**/*.ts'],
      exclude: [],
    }
    await Promise.all([
      writeFile(join(directory, 'package.json'), '{"type":"module"}'),
      writeFile(join(directory, 'tsconfig.json'), JSON.stringify(config)),
      writeFile(
        join(directory, 'src/shared/value.ts'),
        'export const value = "browser-safe";\n',
      ),
      writeFile(
        join(directory, 'src/server.ts'),
        'export const value = "server-only";\n',
      ),
      writeFile(
        join(directory, 'src/browser/entry.ts'),
        'export { value } from "../shared/value.js";\n',
      ),
    ])

    const tsc = fileURLToPath(
      new URL('../../node_modules/typescript/bin/tsc', import.meta.url),
    )
    const args = [
      tsc,
      '-p',
      join(directory, 'tsconfig.json'),
      '--pretty',
      'false',
    ]
    await execute(process.execPath, args)
    expect(
      await readFile(join(directory, 'output/browser/entry.js'), 'utf8'),
    ).toContain('../shared/value.js')

    for (const specifier of ['../server.js', 'node:buffer', 'express']) {
      await writeFile(
        join(directory, 'src/browser/entry.ts'),
        `import * as dependency from "${specifier}";\nexport { dependency };\n`,
      )
      await expect(
        execute(process.execPath, args),
        `Browser import: ${specifier}`,
      ).rejects.toMatchObject({
        stdout: expect.stringMatching(/TS(?:6307|2307|2591)/u),
      })
    }
    await expect(
      stat(join(directory, 'output/server.js')),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 20_000)

it('pins CI workflow actions to full commit SHAs with least-privilege permissions and no live-service steps', async () => {
  const workflowPath = fileURLToPath(
    new URL('../../.github/workflows/ci.yml', import.meta.url),
  )
  const workflow = await readFile(workflowPath, 'utf8')

  expect(workflow).toContain('permissions:\n  contents: read')
  expect(workflow).toContain('runs-on: ubuntu-24.04')
  expect(workflow).toContain(
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
  )
  expect(workflow).toContain('persist-credentials: false')
  expect(workflow).toContain(
    'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020',
  )
  expect(workflow).toMatch(/node-version:\s*['"]24['"]/u)
  expect(workflow).toContain(
    'npx playwright install --with-deps chromium firefox webkit',
  )
  expect(workflow).toContain('npm run verify')
  expect(workflow).not.toContain('test:redis')
  expect(workflow).not.toContain('LASTFM_API_KEY')
  expect(workflow).not.toContain('UPSTASH_REDIS_REST_TOKEN')

  const deployWorkflowPath = fileURLToPath(
    new URL('../../.github/workflows/deploy-vercel.yml', import.meta.url),
  )
  const deployWorkflow = await readFile(deployWorkflowPath, 'utf8')
  expect(deployWorkflow).toContain('permissions:\n  contents: read')
  expect(deployWorkflow).toContain('runs-on: ubuntu-24.04')
  expect(deployWorkflow).toContain(
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
  )
  expect(deployWorkflow).toContain('persist-credentials: false')
  expect(deployWorkflow).toContain(
    'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020',
  )
  expect(deployWorkflow).toContain(
    'npx playwright install --with-deps chromium firefox webkit',
  )
  expect(deployWorkflow).toContain('npm run verify')
  expect(deployWorkflow).toContain('npx --yes vercel@65.8.0')
  expect(deployWorkflow).toContain(
    'node scripts/check-bundle.mjs --require-vercel-output',
  )
  expect(deployWorkflow).toContain('deploy --prebuilt')
})

it('validates Vercel bundle packaging, static asset boundaries, and Linux native binding checks', async () => {
  const rootDir = fileURLToPath(new URL('../..', import.meta.url))
  const checkBundlePath = fileURLToPath(
    new URL('../../scripts/check-bundle.mjs', import.meta.url),
  )
  const tsc = fileURLToPath(
    new URL('../../node_modules/typescript/bin/tsc', import.meta.url),
  )
  await execute(process.execPath, [
    tsc,
    '-p',
    join(rootDir, 'tsconfig.server.json'),
  ])
  await execute(process.execPath, [
    tsc,
    '-p',
    join(rootDir, 'tsconfig.browser.json'),
  ])

  const { stdout } = await execute(process.execPath, [checkBundlePath])
  expect(JSON.parse(stdout.trim())).toMatchObject({
    event: 'BUNDLE_VERIFIED',
    fontGitBlobSha1: 'f56224957fb13a81b4c14bac34f2f058a017f9fb',
  })

  const cacheDirectory = fileURLToPath(
    new URL('../../node_modules/.cache/', import.meta.url),
  )
  await mkdir(cacheDirectory, { recursive: true })
  const fakeVercelDir = await mkdtemp(
    join(cacheDirectory, 'lastfm-vercel-output-'),
  )
  try {
    await expect(
      execute(process.execPath, [
        checkBundlePath,
        '--require-vercel-output',
        '--vercel-output',
        fakeVercelDir,
      ]),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        'missing the widget serverless function directory (functions/index.func or functions/src/index.func)',
      ),
    })

    await mkdir(join(fakeVercelDir, 'static/assets/fonts'), { recursive: true })
    await writeFile(
      join(fakeVercelDir, 'static/assets/fonts/NotoSansCJKjp-Regular.otf'),
      'fake-font',
    )
    await writeFile(
      join(fakeVercelDir, 'static/resvgjs.linux-x64-gnu.node'),
      'fake-binding',
    )
    await mkdir(join(fakeVercelDir, 'functions/other.func/assets/fonts'), {
      recursive: true,
    })
    await writeFile(
      join(
        fakeVercelDir,
        'functions/other.func/assets/fonts/NotoSansCJKjp-Regular.otf',
      ),
      'fake-font',
    )
    await writeFile(
      join(fakeVercelDir, 'functions/other.func/resvgjs.linux-x64-gnu.node'),
      'fake-binding',
    )

    await expect(
      execute(process.execPath, [
        checkBundlePath,
        '--require-vercel-output',
        '--vercel-output',
        fakeVercelDir,
      ]),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        'missing the widget serverless function directory (functions/index.func or functions/src/index.func)',
      ),
    })

    await mkdir(join(fakeVercelDir, 'functions/index.func/assets/fonts'), {
      recursive: true,
    })
    await expect(
      execute(process.execPath, [
        checkBundlePath,
        '--require-vercel-output',
        '--vercel-output',
        fakeVercelDir,
      ]),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        'missing assets/fonts/NotoSansCJKjp-Regular.otf',
      ),
    })

    await writeFile(
      join(
        fakeVercelDir,
        'functions/index.func/assets/fonts/NotoSansCJKjp-Regular.otf',
      ),
      'fake-font',
    )
    await expect(
      execute(process.execPath, [
        checkBundlePath,
        '--require-vercel-output',
        '--vercel-output',
        fakeVercelDir,
      ]),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining(
        'missing the Linux @resvg/resvg-js native binding',
      ),
    })

    await writeFile(
      join(fakeVercelDir, 'functions/index.func/resvgjs.linux-x64-gnu.node'),
      'fake-binding',
    )
    const verifiedOutput = await execute(process.execPath, [
      checkBundlePath,
      '--require-vercel-output',
      '--vercel-output',
      fakeVercelDir,
    ])
    expect(JSON.parse(verifiedOutput.stdout.trim())).toMatchObject({
      event: 'BUNDLE_VERIFIED',
    })

    await rm(join(fakeVercelDir, 'functions/index.func'), {
      recursive: true,
      force: true,
    })
    await mkdir(join(fakeVercelDir, 'functions/index.func'), {
      recursive: true,
    })
    await writeFile(
      join(fakeVercelDir, 'functions/index.func/.vc-config.json'),
      JSON.stringify({
        runtime: 'nodejs24.x',
        handler: 'src/index.js',
        filePathMap: {
          'assets/fonts/NotoSansCJKjp-Regular.otf':
            '/tmp/NotoSansCJKjp-Regular.otf',
          'node_modules/@resvg/resvg-js-linux-x64-gnu/resvgjs.linux-x64-gnu.node':
            '/tmp/resvgjs.linux-x64-gnu.node',
        },
      }),
    )
    const verifiedFilePathMapOutput = await execute(process.execPath, [
      checkBundlePath,
      '--require-vercel-output',
      '--vercel-output',
      fakeVercelDir,
    ])
    expect(JSON.parse(verifiedFilePathMapOutput.stdout.trim())).toMatchObject({
      event: 'BUNDLE_VERIFIED',
    })
  } finally {
    await rm(fakeVercelDir, { recursive: true, force: true })
  }
}, 20_000)

it('enforces canonical origin isolation between disposable test Redis and production Redis', () => {
  expect(() =>
    requireRedisTestCredentials({
      TEST_UPSTASH_REDIS_REST_URL: 'https://redis.example/',
      TEST_UPSTASH_REDIS_REST_TOKEN: 'test-token',
      UPSTASH_REDIS_REST_URL: 'https://redis.example',
    }),
  ).toThrow(/must not match UPSTASH_REDIS_REST_URL/u)
  expect(() =>
    requireRedisTestCredentials({
      TEST_UPSTASH_REDIS_REST_URL: 'https://REDIS.EXAMPLE:443/v1',
      TEST_UPSTASH_REDIS_REST_TOKEN: 'test-token',
      UPSTASH_REDIS_REST_URL: 'https://redis.example',
    }),
  ).toThrow(/must not match UPSTASH_REDIS_REST_URL/u)
  expect(() =>
    requireRedisTestCredentials({
      TEST_UPSTASH_REDIS_REST_URL: 'https://test-redis.example',
      TEST_UPSTASH_REDIS_REST_TOKEN: 'test-token',
      UPSTASH_REDIS_REST_URL: 'not-a-valid-url',
    }),
  ).toThrow(/must not match UPSTASH_REDIS_REST_URL/u)
  expect(
    requireRedisTestCredentials({
      TEST_UPSTASH_REDIS_REST_URL: 'https://test-redis.example',
      TEST_UPSTASH_REDIS_REST_TOKEN: 'test-token',
      UPSTASH_REDIS_REST_URL: 'https://prod-redis.example',
    }),
  ).toEqual({
    redisRestUrl: 'https://test-redis.example/',
    redisRestToken: 'test-token',
  })
})

it('validates smoke script configuration and runs active and maintenance smoke checks', async () => {
  expect(() => validateSmokeConfig({})).toThrow(/SMOKE_BASE_URL/u)
  expect(() =>
    validateSmokeConfig({
      SMOKE_BASE_URL: 'https://widget.example.com',
      SMOKE_LASTFM_USER: 'bad!user',
    }),
  ).toThrow(/SMOKE_LASTFM_USER/u)
  expect(() =>
    validateSmokeConfig({
      SMOKE_BASE_URL: 'http://widget.example.com',
      SMOKE_LASTFM_USER: 'demo',
    }),
  ).toThrow(/https: for all remote deployments/u)
  expect(() =>
    validateSmokeConfig({
      SMOKE_BASE_URL: 'https://widget.example.com/',
      SMOKE_LASTFM_USER: 'demo',
    }),
  ).toThrow(/bare origin/u)
  expect(
    validateSmokeConfig({
      SMOKE_BASE_URL: 'https://widget.example.com',
      SMOKE_LASTFM_USER: 'demo_user-1',
    }),
  ).toMatchObject({
    baseUrl: 'https://widget.example.com',
    username: 'demo_user-1',
    expectMaintenance: false,
  })

  const rootDir = fileURLToPath(new URL('../..', import.meta.url))
  const tsc = fileURLToPath(
    new URL('../../node_modules/typescript/bin/tsc', import.meta.url),
  )
  await execute(process.execPath, [
    tsc,
    '-p',
    join(rootDir, 'tsconfig.browser.json'),
  ])

  function createInMemorySmokeFetch(serviceEnabled: boolean) {
    const origin = 'https://widget.example.com'
    const clock = new FakeClock()
    const store = new FakeStore(clock)
    let providerCalls = 0
    const serverApp = express()
    serverApp.disable('x-powered-by')
    serverApp.use((_request, response, next) => {
      applyResponseHeaders(response)
      response.setHeader('Cache-Control', 'public, max-age=0, must-revalidate')
      next()
    })
    serverApp.use(
      express.static(fileURLToPath(new URL('../../public/', import.meta.url)), {
        index: false,
        dotfiles: 'deny',
        redirect: false,
        etag: false,
        lastModified: false,
      }),
    )
    serverApp.use(
      configureApp(express(), {
        config: serviceConfig({ publicBaseUrl: origin, serviceEnabled }),
        clock,
        store,
        isVercel: false,
        report: () => {},
        provider: async (user) => {
          providerCalls += 1
          return syntheticSnapshot(clock, user)
        },
      }),
    )

    const fetchImpl = async (input: string | URL, init?: RequestInit) => {
      const parsed = new URL(String(input))
      const pathAndQuery = `${parsed.pathname}${parsed.search}`
      const headersRecord: Record<string, string> = {}
      if (init?.headers) {
        const normalized = new Headers(init.headers)
        normalized.forEach((value, key) => {
          headersRecord[key] = value
        })
      }
      const res = await requestApp(
        serverApp,
        pathAndQuery,
        init?.method ?? 'GET',
        headersRecord,
      )
      return {
        status: res.status,
        headers: res.headers,
        arrayBuffer: async () =>
          res.body.buffer.slice(
            res.body.byteOffset,
            res.body.byteOffset + res.body.byteLength,
          ),
      } as unknown as Response
    }

    return { origin, fetchImpl, calls: () => providerCalls }
  }

  const active = createInMemorySmokeFetch(true)
  const activeSummary = await runSmokeChecks(
    {
      SMOKE_BASE_URL: active.origin,
      SMOKE_LASTFM_USER: 'demo',
      LASTFM_API_KEY: 'super-secret-lastfm-key',
    },
    active.fetchImpl,
  )
  expect(activeSummary).toMatchObject({
    event: 'SMOKE_PASSED',
    mode: 'active',
    pngDimensions: { width: 1200, height: 1680 },
    cacheSharedPreservedFetchedAt: true,
  })
  expect(active.calls()).toBe(1)

  const maintenance = createInMemorySmokeFetch(false)
  const maintenanceSummary = await runSmokeChecks(
    {
      SMOKE_BASE_URL: maintenance.origin,
      SMOKE_LASTFM_USER: 'demo',
      SMOKE_EXPECT_MAINTENANCE: 'true',
    },
    maintenance.fetchImpl,
  )
  expect(maintenanceSummary).toEqual({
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
  })
  expect(maintenance.calls()).toBe(0)
}, 20_000)
