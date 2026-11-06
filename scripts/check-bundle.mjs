import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const EXPECTED_FONT_GIT_BLOB_SHA1 = 'f56224957fb13a81b4c14bac34f2f058a017f9fb'
const FORBIDDEN_PUBLIC_PATTERNS = [
  /\bnode:/u,
  /@upstash\/redis/u,
  /@resvg\/resvg-js/u,
  /\bfontkit\b/u,
  /\bexpress\b/u,
  /LASTFM_API_KEY/u,
  /UPSTASH_REDIS_REST_TOKEN/u,
  /RATE_LIMIT_SALT/u,
  /RATE_LIMIT_SECRET/u,
  /\/storage\//u,
  /\/lastfm\//u,
  /\/service\//u,
  /\/http\//u,
  /\/render\//u,
]

function walkFiles(dir) {
  const results = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath))
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      results.push(fullPath)
    }
  }
  return results
}

function computeGitBlobSha1(buffer) {
  const header = Buffer.from(`blob ${buffer.byteLength}\0`, 'utf8')
  return createHash('sha1').update(header).update(buffer).digest('hex')
}

export function checkBundle({
  rootDir = fileURLToPath(new URL('..', import.meta.url)),
  requireVercelOutput = false,
  vercelOutputDir,
} = {}) {
  const resolvedRoot = resolve(rootDir)

  const vercelJsonPath = join(resolvedRoot, 'vercel.json')
  if (!existsSync(vercelJsonPath)) {
    throw new Error('Missing vercel.json.')
  }
  const vercelConfig = JSON.parse(readFileSync(vercelJsonPath, 'utf8'))
  if (vercelConfig?.framework !== 'express') {
    throw new Error(
      'vercel.json must configure framework: "express" so src/index.ts is built as the Express entrypoint.',
    )
  }
  if (vercelConfig?.git?.deploymentEnabled !== false) {
    throw new Error(
      'vercel.json must configure git.deploymentEnabled: false (SHA-256 repo deploys via GitHub Actions + Vercel CLI).',
    )
  }
  const fnConfig = vercelConfig?.functions?.['src/index.ts']
  if (
    !fnConfig ||
    typeof fnConfig.maxDuration !== 'number' ||
    fnConfig.maxDuration > 15
  ) {
    throw new Error(
      'vercel.json must configure src/index.ts with maxDuration <= 15.',
    )
  }
  if (fnConfig.includeFiles !== 'assets/fonts/**') {
    throw new Error(
      'vercel.json must configure src/index.ts with includeFiles: "assets/fonts/**".',
    )
  }
  const staticHeaders = Array.isArray(vercelConfig.headers)
    ? vercelConfig.headers
    : []
  const hasRevalidatingStaticRule = staticHeaders.some(
    (rule) =>
      Array.isArray(rule.headers) &&
      rule.headers.some(
        (header) =>
          header.key === 'Cache-Control' &&
          header.value === 'public, max-age=0, must-revalidate',
      ),
  )
  if (!hasRevalidatingStaticRule) {
    throw new Error(
      'vercel.json must configure "Cache-Control: public, max-age=0, must-revalidate" for unhashed static assets.',
    )
  }

  const fontPath = join(resolvedRoot, 'assets/fonts/NotoSansCJKjp-Regular.otf')
  if (!existsSync(fontPath)) {
    throw new Error(
      'Missing vendored font at assets/fonts/NotoSansCJKjp-Regular.otf.',
    )
  }
  const fontBytes = readFileSync(fontPath)
  const actualBlobSha1 = computeGitBlobSha1(fontBytes)
  if (actualBlobSha1 !== EXPECTED_FONT_GIT_BLOB_SHA1) {
    throw new Error(
      `Vendored font Git blob SHA-1 mismatch: expected ${EXPECTED_FONT_GIT_BLOB_SHA1}, got ${actualBlobSha1}.`,
    )
  }

  for (const requiredFile of [
    'dist/index.js',
    'dist/http/app.js',
    'dist/render/svg.js',
    'dist/render/png.js',
    'public/widget.css',
    'public/site.css',
    'public/assets/browser/embed.js',
    'public/assets/browser/configurator.js',
    'public/assets/shared/options.js',
    'public/assets/shared/presentation.js',
    'public/assets/shared/snippets.js',
  ]) {
    const fullPath = join(resolvedRoot, requiredFile)
    if (!existsSync(fullPath) || statSync(fullPath).size === 0) {
      throw new Error(`Missing or empty compiled artifact: ${requiredFile}.`)
    }
  }

  const publicFiles = walkFiles(join(resolvedRoot, 'public'))
  for (const filePath of publicFiles) {
    const rel = relative(resolvedRoot, filePath)
    if (
      (rel.endsWith('.ts') && !rel.endsWith('.d.ts')) ||
      rel.endsWith('.map')
    ) {
      throw new Error(`Unexpected source or map file inside public/: ${rel}.`)
    }
    const content = readFileSync(filePath, 'utf8')
    for (const pattern of FORBIDDEN_PUBLIC_PATTERNS) {
      if (pattern.test(content)) {
        throw new Error(
          `Forbidden server/secret reference (${pattern}) found in ${rel}.`,
        )
      }
    }
  }

  const outputDir = vercelOutputDir
    ? resolve(vercelOutputDir)
    : join(resolvedRoot, '.vercel/output')
  if (requireVercelOutput || vercelOutputDir !== undefined) {
    if (!existsSync(outputDir)) {
      throw new Error(`Expected Vercel output directory at ${outputDir}.`)
    }
    const functionsDir = join(outputDir, 'functions')
    const widgetFuncCandidates = [
      join(functionsDir, 'src/index.func'),
      join(functionsDir, 'src/index.ts.func'),
      join(functionsDir, 'index.func'),
      join(functionsDir, 'api/index.func'),
      join(functionsDir, '_.func'),
    ]
    const widgetFuncDir = widgetFuncCandidates.find((candidate) =>
      existsSync(candidate),
    )
    if (!widgetFuncDir) {
      throw new Error(
        'Vercel output bundle is missing the widget serverless function directory (functions/index.func or functions/src/index.func).',
      )
    }
    const functionFiles = walkFiles(widgetFuncDir).map((file) =>
      relative(widgetFuncDir, file).replaceAll('\\', '/'),
    )
    const vcConfigPath = join(widgetFuncDir, '.vc-config.json')
    if (existsSync(vcConfigPath)) {
      const vcConfig = JSON.parse(readFileSync(vcConfigPath, 'utf8'))
      if (vcConfig.filePathMap && typeof vcConfig.filePathMap === 'object') {
        for (const mappedPath of Object.keys(vcConfig.filePathMap)) {
          functionFiles.push(mappedPath.replaceAll('\\', '/'))
        }
      }
    }
    const hasBundledFont = functionFiles.some(
      (file) =>
        file === 'assets/fonts/NotoSansCJKjp-Regular.otf' ||
        file.endsWith('/assets/fonts/NotoSansCJKjp-Regular.otf'),
    )
    if (!hasBundledFont) {
      throw new Error(
        'Vercel output bundle is missing assets/fonts/NotoSansCJKjp-Regular.otf.',
      )
    }
    const hasLinuxResvgBinding = functionFiles.some((file) =>
      /(?:^|\/)resvgjs\.linux-[a-z0-9_-]+\.node$/iu.test(file),
    )
    if (!hasLinuxResvgBinding) {
      throw new Error(
        'Vercel output bundle is missing the Linux @resvg/resvg-js native binding (resvgjs.linux-*.node).',
      )
    }
  }

  return {
    verifiedPublicFiles: publicFiles.length,
    fontGitBlobSha1: actualBlobSha1,
  }
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isMain) {
  const args = process.argv.slice(2)
  const requireVercelOutput = args.includes('--require-vercel-output')
  const outputIndex = args.indexOf('--vercel-output')
  const vercelOutputDir = outputIndex >= 0 ? args[outputIndex + 1] : undefined
  const summary = checkBundle({
    requireVercelOutput,
    ...(vercelOutputDir !== undefined ? { vercelOutputDir } : {}),
  })
  console.info(JSON.stringify({ event: 'BUNDLE_VERIFIED', ...summary }))
}
