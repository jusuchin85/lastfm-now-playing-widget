# Contributing to Last.fm Now Playing Widget

Thank you for your interest in contributing to **Last.fm Now Playing Widget**! This document covers local development setup, architectural boundaries, coding standards, and the verification checks required before submitting a pull request.

## Code of Conduct & Security

- Please keep discussions, issues, and pull requests constructive, respectful, and focused on technical merit.
- **Do not report security vulnerabilities in public issues or pull requests.** Follow the private reporting process in [`SECURITY.md`](SECURITY.md).

## Prerequisites

- **Node.js**: `24.x` (pinned in `.node-version` and `package.json#engines`)
- **npm**: `11.x` (`packageManager: "npm@11.6.2"`)

## Local Development Setup

1. **Install dependencies and Playwright browser binaries**:

   ```bash
   npm ci
   npx playwright install chromium firefox webkit
   ```

   On Linux, pass `--with-deps` (`npx playwright install --with-deps chromium firefox webkit`) if system browser libraries are not yet installed.

2. **Start the local fixture server in offline mode** (no Last.fm API key or Upstash Redis credentials required):

   ```bash
   npm run build
   npx tsx tests/serve-fixture.ts
   ```

   Visit `http://127.0.0.1:3100/` to inspect the web configurator, `/embed`, `/widget.svg`, `/widget.png`, `/api/recent`, and `/health` backed by deterministic synthetic fixtures.

3. **Optional live-credential development server**:

   Copy `.env.example` to `.env.local` (which is gitignored), populate your own Last.fm and Upstash Redis credentials (see [`docs/deployment.md`](docs/deployment.md)), and run:

   ```bash
   npm run build
   npm run dev
   ```

   Visit `http://127.0.0.1:3000/` to test against live Last.fm and Upstash Redis endpoints.

## Architecture & Guardrails

When making changes, preserve these core invariants:

1. **Pure Renderers (`src/render/`)**:
   - `renderSvg`, `renderPng`, and `renderEmbedPage` must remain pure functions of `(data: WidgetData, options: WidgetOptions)`.
   - Never add network requests, timers, or Redis/filesystem I/O inside `src/render/` (beyond the one-time startup load of the vendored `assets/fonts/NotoSansCJKjp-Regular.otf` font).
2. **Browser / Server Boundary (`tsconfig.browser.json`)**:
   - Browser scripts under `src/browser/` may only import from `src/browser/` and `src/shared/`.
   - `tsconfig.browser.json` (`"noResolve": true`) and `scripts/check-bundle.mjs` enforce that server code and secrets never enter `public/assets/`.
3. **Dependency Injection for Testability**:
   - Inject `Clock`, `SnapshotStore`, and `RecentDependencies` into service handlers rather than calling `Date.now()`, `fetch()`, or Upstash SDK methods directly inside orchestration logic.
4. **No Personal Data or Secrets in Fixtures**:
   - All unit and E2E fixtures under `tests/fixtures/` must use synthetic data only.

## Coding Standards

- **Language & Modules**: TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`), ESM (`"type": "module"`). Relative imports in TypeScript source files must use explicit `.js` extensions.
- **Formatting & Linting**:
  - **Biome** (`npm run lint`) enforces static analysis and import organisation.
  - **Prettier** (`npx prettier --single-quote --no-semi --check .`) formats Markdown, JSON, YAML, CSS, and TypeScript files (`2` spaces, `80` line width, single quotes, no semicolons, `lf` line endings).
- **Spelling**: Use Australian/British English (`normalise`, `sanitise`, `behaviour`, `colour`) in prose, comments, and commit messages while preserving standard web/API identifiers (`color` in CSS/SVG, `Referer`/`Referrer-Policy` headers).

## Verification Gate

Before opening a pull request, run the full local verification suite and ensure all checks pass with zero warnings or errors:

```bash
npm run verify
node scripts/check-bundle.mjs
npx prettier --single-quote --no-semi --check .
```

What `npm run verify` runs:

1. `npm run lint` — Biome lint and formatting checks
2. `npm run typecheck` — TypeScript type-checking across `tsconfig.server.json`, `tsconfig.browser.json`, and `tsconfig.test.json`
3. `npm run test:unit` — Vitest unit test suite (`tests/unit/`)
4. `npm run build` — Server (`dist/`) and browser (`public/assets/`) builds
5. `npm run test:e2e` — Playwright end-to-end tests across Chromium, Firefox, and WebKit (`tests/e2e/`)

If you modified Redis Lua scripts or Upstash coordination logic (`src/storage/`, `src/service/`), also run `npm run test:redis` against a disposable test Upstash Redis instance (`TEST_UPSTASH_REDIS_REST_URL` and `TEST_UPSTASH_REDIS_REST_TOKEN`).

## Pull Request Process

1. Create a focused branch for your change.
2. Add or update unit and/or E2E tests covering any new behaviour or bug fix.
3. Update relevant documentation in `README.md` or `docs/` if routes, query parameters, or operational behaviour changed.
4. Verify that `npm run verify`, `node scripts/check-bundle.mjs`, and `npx prettier --single-quote --no-semi --check .` pass cleanly.
5. Open a pull request against `main` with a clear summary of the problem, solution, and verification steps.
