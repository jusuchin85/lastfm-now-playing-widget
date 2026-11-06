# lastfm-now-playing-widget

[![CI](https://github.com/jusuchin85/lastfm-now-playing-widget/actions/workflows/ci.yml/badge.svg)](https://github.com/jusuchin85/lastfm-now-playing-widget/actions/workflows/ci.yml)
[![Deploy to Vercel](https://github.com/jusuchin85/lastfm-now-playing-widget/actions/workflows/deploy-vercel.yml/badge.svg)](https://github.com/jusuchin85/lastfm-now-playing-widget/actions/workflows/deploy-vercel.yml)
![Node.js 24.x](https://img.shields.io/badge/Node.js-24.x-339933?logo=nodedotjs&logoColor=fff)
![TypeScript 7.0.2](https://img.shields.io/badge/TypeScript-7.0.2-3178C6?logo=typescript&logoColor=fff)

Configurable Last.fm **Now Playing** and recent-listening history widgets for **GitHub profile READMEs**, **AniList profiles**, and **personal websites**.

A single public data service renders three representations from one shared, Redis-coordinated Last.fm snapshot model:

- **Self-contained SVG (`/widget.svg`)** — Outlined glyph paths (`NotoSansCJKjp-Regular.otf`) and optional inline base64 Now Playing cover art, safe for GitHub Camo.
- **Retina 2x PNG (`/widget.png`)** — Native `@resvg/resvg-js` raster snapshot (`640×600` to `1600×2880` px) verified for AniList profiles and image embeds.
- **Live-refreshing HTML (`/embed`)** — Accessible, server-rendered HTML widget that polls `/api/recent` every 30 seconds while visible in a browser.

Live production instance: [`https://lastfm-now-playing-widget.vercel.app`](https://lastfm-now-playing-widget.vercel.app)

### Documentation Index

- [HTTP API and Route Reference](docs/api.md)
- [Embedding Guide (GitHub, AniList & Websites)](docs/embedding.md)
- [Platform Compatibility Matrix](docs/compatibility.md)
- [Deployment and Operations Runbook](docs/deployment.md)
- [Implementation Plan & Specification](plan/feature-lastfm-widget-1.md)
- [Third-Party Notices](THIRD_PARTY_NOTICES.md)

---

## Technology Stack

All direct runtime and development dependencies are pinned to exact versions (`save-exact=true` in `.npmrc`):

| Category                | Technology                  | Version                      | Purpose                                                      |
| ----------------------- | --------------------------- | ---------------------------- | ------------------------------------------------------------ |
| **Runtime**             | Node.js                     | `24.x` (`.node-version: 24`) | Server & build runtime (ES2024 modules)                      |
| **Package Manager**     | npm                         | `11.6.2`                     | Locked dependency management                                 |
| **Language**            | TypeScript                  | `7.0.2`                      | Strict server, browser & test compilation                    |
| **HTTP Framework**      | Express                     | `5.2.1`                      | Route dispatch, headers & Vercel entry point                 |
| **Shared Coordination** | `@upstash/redis`            | `1.39.0`                     | Fixed-endpoint REST/Lua snapshots, locks & rate budgets      |
| **Font Layout & Paths** | `fontkit`                   | `2.0.4`                      | OpenType glyph metrics & SVG `<path>` outline extraction     |
| **PNG Rasteriser**      | `@resvg/resvg-js`           | `2.6.2`                      | Native 2x SVG-to-PNG rendering with system fonts disabled    |
| **Bundled CJK Font**    | `NotoSansCJKjp-Regular.otf` | Commit `f8d15753`            | ASCII, Latin-1, Japanese Kana & CJK Unified Ideographs       |
| **Static Analysis**     | `@biomejs/biome`            | `2.5.15`                     | Linting & import sorting (`biome.json`)                      |
| **Unit & Redis Tests**  | Vitest                      | `5.0.3`                      | Offline unit test suite & disposable Redis integration suite |
| **Browser E2E Tests**   | `@playwright/test`          | `1.63.0`                     | Chromium, Firefox & WebKit verification (`320` & `600` px)   |
| **Dev Runner**          | `tsx`                       | `4.23.15`                    | Local watch server (`scripts/dev.ts`)                        |

---

## Project Architecture

The application strictly separates **request validation**, **upstream provider access**, **shared Redis coordination**, **pure presentation/rendering**, and **HTTP/browser transport**:

```mermaid
flowchart LR
  Client["GitHub Camo / AniList / Browser"] --> HTTP["Express HTTP Layer\n(src/http/app.ts)"]
  HTTP --> Limit["Client IP Rate Limiter\n120 req / 60s (HMAC-SHA256)"]
  Limit --> Service["Snapshot Orchestrator\n(src/service/recent.ts)"]
  Service <--> Redis[("Upstash Redis\nSnapshots, Single-Flight Locks,\n60/min Upstream Budget")]
  Service --> LastFM["Last.fm API + Fastly CDN\n(src/lastfm/client.ts)"]
  Service --> Render["Pure Renderers (src/render/*)\n• /widget.svg (fontkit paths)\n• /widget.png (@resvg/resvg-js 2x)\n• /embed (HTML + /assets/browser/embed.js)\n• /api/recent (JSON)"]
```

### HTTP Routes

| Route         | Content-Type                      | Framing             | Description                                                                                                          |
| ------------- | --------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `/`           | `text/html; charset=utf-8`        | `DENY`              | Web configurator with explicit-submit PNG preview and copyable platform snippets.                                    |
| `/health`     | `application/json; charset=utf-8` | `DENY`              | Process and configuration readiness check (`200` when enabled, `503` when disabled). Never queries Last.fm or Redis. |
| `/api/recent` | `application/json; charset=utf-8` | `DENY`              | Normalised `WidgetData` JSON for `user` and optional `count` (`1..20`, default `10`).                                |
| `/widget.svg` | `image/svg+xml; charset=utf-8`    | `DENY`              | Self-contained SVG snapshot with outlined glyph paths and optional inline base64 Now Playing cover art.              |
| `/widget.png` | `image/png`                       | `DENY`              | Native 2x PNG snapshot (`640×600` to `1600×2880` px) rasterised from the SVG layout.                                 |
| `/embed`      | `text/html; charset=utf-8`        | `frame-ancestors *` | Server-rendered HTML widget with visible-page 30-second live polling.                                                |

### Shared Cache & Rate-Limit Semantics

- **Shared snapshot key**: Keyed by lowercase username (`count`, `theme`, `width` and output format share one cached snapshot of up to 20 completed scrobbles plus any active track).
- **Freshness & retention**: Snapshots are fresh for **30 seconds** (`freshUntil`) and retained for up to **5 minutes** (`expiresAt`) for stale fallback during transient upstream errors.
- **State transitions**: At `freshUntil`, any active track is demoted from `"Now playing"` to `"Last seen playing"`. At `expiresAt`, listening history is cleared.
- **Atomic Redis Lua coordination**: Single-flight 5-second owner-checked refresh leases prevent cache stampedes; global upstream attempts are capped at **60/min** per API key, and client requests are capped at **120/min** per HMAC-SHA256 hashed IP.

---

## Getting Started

### Prerequisites

- **Node.js `24.x`** and **npm `11.6.2`**
- _(Optional, for local live mode)_ A Last.fm API key and an Upstash Redis REST database
- _(On GitHub-managed macOS workstations)_ Use `gh cfs -- npm ...` when fetching packages from the registry

### Installation

```sh
npm ci
npx playwright install chromium firefox webkit
```

### Environment Configuration (`.env.local`)

Copy `.env.example` to `.env.local` for local development (`npm run dev`). All offline tests (`npm run verify`) run with synthetic fixtures and do **not** require `.env.local`:

```sh
SERVICE_ENABLED=true
PUBLIC_BASE_URL=http://127.0.0.1:3000
LASTFM_API_KEY=your_lastfm_api_key
UPSTASH_REDIS_REST_URL=https://your-instance.upstash.io
UPSTASH_REDIS_REST_TOKEN=your_upstash_redis_rest_token
RATE_LIMIT_SALT=at_least_32_bytes_of_random_secret_material
CACHE_NAMESPACE=local-dev
```

### Running Locally

```sh
npm run build
npm run dev
```

This starts the local server on `http://127.0.0.1:3000`.

---

## Project Structure

```text
├── .github/workflows/
│   ├── ci.yml                  # Ubuntu 24.04 + Node 24 verification pipeline (lint, typecheck, unit, build, E2E)
│   └── deploy-vercel.yml       # SHA-256 Git compatible prebuilt Vercel deployment workflow
├── assets/fonts/
│   ├── NotoSansCJKjp-Regular.otf # Pinned CJK OpenType font for deterministic SVG/PNG text paths
│   ├── OFL.txt                 # SIL Open Font License 1.1
│   └── provenance.json         # Upstream commit & SHA-1 Git blob provenance
├── docs/
│   ├── api.md                  # Route, query parameter, JSON & error contracts
│   ├── compatibility.md        # Measured GitHub, AniList & browser compatibility matrix
│   ├── deployment.md           # Environment variables, Vercel prebuilt pipeline & runbook
│   └── embedding.md            # Platform embedding snippets & layout notes
├── plan/
│   └── feature-lastfm-widget-1.md # Architecture, requirements & phase completion records
├── public/
│   ├── site.css                # Configurator stylesheet
│   └── widget.css              # Live HTML embed stylesheet (aligned with presentation tokens)
├── scripts/
│   ├── check-bundle.mjs        # Verifies public/ boundaries, font SHA-1 & .vercel/output native binding
│   ├── dev.ts                  # Local development server (127.0.0.1:3000)
│   └── smoke.mjs               # Remote deployment smoke test runner
├── src/
│   ├── browser/                # Client-only TypeScript compiled to public/assets/browser/
│   ├── http/                   # Express app, security headers, caching & error responses
│   ├── lastfm/                 # Bounded Last.fm client, cover-art verifier & payload normaliser
│   ├── render/                 # Pure SVG, PNG, HTML embed & configurator renderers
│   ├── service/                # Snapshot orchestration, client rate limiter, runtime & errors
│   ├── shared/                 # Browser-safe contracts, options, presentation tokens & snippets
│   ├── storage/                # Upstash Redis fixed-endpoint adapter & Lua scripts
│   ├── config.ts               # Fail-closed environment configuration loader
│   └── index.ts                # Default-exported Express instance for Vercel Node 24 runtime
└── tests/
    ├── e2e/                    # Playwright tests (Chromium, Firefox, WebKit at 320px & 600px)
    ├── fixtures/               # Synthetic Last.fm payloads
    ├── helpers/                # FakeClock, FakeStore, HTTP/render/service test harnesses
    ├── redis/                  # Disposable Upstash Redis multi-client & concurrency suites
    └── unit/                   # 19 offline Vitest unit test suites (1,083 tests)
```

---

## Key Features

- **Universal Platform Coverage**:
  - **GitHub Profile `README.md`**: Verified linked SVG (`github-svg`) and 2x PNG (`github-png`) through GitHub Camo.
  - **AniList Profile (`About`)**: Verified linked Markdown 2x PNG (`anilist-markdown-png`), plus experimental native/SVG candidates and a standalone link fallback.
  - **Websites & Blogs**: Responsive, live-polling HTML `<iframe>` (`/embed`) and linked `<img>` snippets.
- **Inline Static Now Playing Cover Art**: Fetches active-track thumbnails server-side from `https://lastfm.freetls.fastly.net/i/u/...` (`<= 64 KiB`, 1.5s deadline), verifies static PNG/JPEG magic bytes (rejecting GIFs and animated PNG `acTL` chunks), and embeds a self-contained `data:image/(png|jpeg);base64,...` URI.
- **Deterministic CJK & Latin Typography**: Converts text to measured SVG `<path>` outlines with grapheme-safe `...` truncation using `fontkit` and `NotoSansCJKjp-Regular.otf` — zero external font requests or system-font discrepancies.
- **Accessible & Resilient Live Embed**: Works with JavaScript disabled on initial load; when visible, polls `/api/recent` every 30s, pauses when hidden, honours `Retry-After` headers, and demotes/expires stale playback state on schedule.
- **Interactive Web Configurator (`/`)**: Generates deterministic URLs from `PUBLIC_BASE_URL` with live PNG preview and keyboard-accessible clipboard copy controls.

---

## Development Workflow

- **Branching**: Create feature/fix branches from `main` using `git new jusuchin85/$(date +"%Y-%m-%d")_<topic>`.
- **Verification Gate**: Run `npm run verify && node scripts/check-bundle.mjs` before every commit.
- **CI Pipeline (`.github/workflows/ci.yml`)**: Runs on every push to `main` and pull request on `ubuntu-24.04` with Node.js 24, pinned full-length action commit SHAs, `permissions: contents: read`, and zero live secrets.
- **Prebuilt Vercel Deployment (`.github/workflows/deploy-vercel.yml`)**: Because this repository uses Git's `sha256` object format (`extensions.objectformat=sha256`), GitHub Actions checks out the repo natively, runs `npm run verify`, executes `vercel build`, validates the packaged Linux function via `node scripts/check-bundle.mjs --require-vercel-output`, and deploys via `vercel deploy --prebuilt`.

---

## Coding Standards

- **Strict TypeScript Isolation**:
  - `tsconfig.server.json` compiles server code into `dist/`.
  - `tsconfig.browser.json` compiles `src/browser/**` and `src/shared/**` into `public/assets/` with `composite: true` and `noResolve: true`, preventing any server module or Node built-in from leaking into client assets at compile time.
  - Compiler flags include `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `verbatimModuleSyntax: true`, and `isolatedModules: true`.
- **Formatting & Linting (`biome.json` & Prettier)**: Formatted with Prettier (`singleQuote: true`, `semi: false`, `80` line width) and linted via `@biomejs/biome@2.5.15` (`npm run lint`) with automatic import sorting.
- **Security & Privacy Invariants**:
  - Context-specific escaping (`escapeXml`, `escapeHtml`) for all untrusted Last.fm strings; browser DOM updates use `createElement` and `textContent` only.
  - All outbound requests (`Last.fm`, `Fastly CDN`, `Upstash Redis`) enforce `https:`, `redirect: "error"`, single-attempt non-retrying execution, strict timeouts, and byte-bounded response readers.
  - Structured logs emit only metadata-free JSON event codes and HTTP statuses — never usernames, track titles, IP addresses, or secrets.
- **Language & Commit Conventions**: AU English throughout documentation, UI copy, and commit messages. Commits follow Conventional Commits (`<type>(frontend|backend|config): <subject>`, max 50-character subject, 72-character body wrap).

---

## Testing

| Command              | Scope                   | Description                                                                                                                                                                                                                                         |
| -------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run verify`     | Full local gate         | Runs `lint`, `typecheck`, `test:unit`, `build`, and `test:e2e` offline with zero external network calls.                                                                                                                                            |
| `npm run test:unit`  | `tests/unit/*.test.ts`  | **1,083 unit tests** across 19 files covering option validation, Last.fm normalisation, static cover-art verification, Redis Lua semantics via `FakeStore`, SVG/PNG/HTML rendering, font SHA-1 provenance, HTTP headers/ETags, and browser polling. |
| `npm run test:e2e`   | `tests/e2e/*.spec.ts`   | **54 Playwright tests** across Chromium, Firefox, and WebKit at `320×960` and `600×960` against `tests/serve-fixture.ts` (verifies zero horizontal overflow, `>= 4.5:1` contrast, XML/PNG decoding, keyboard navigation, and live polling).         |
| `npm run test:redis` | `tests/redis/*.test.ts` | Multi-client integration and 20-request concurrency/stampede tests against a dedicated disposable Upstash Redis database (`TEST_UPSTASH_REDIS_REST_URL`).                                                                                           |
| `npm run smoke`      | `scripts/smoke.mjs`     | Live deployment verification across `/`, `/health`, `/api/recent`, `/widget.svg`, `/widget.png`, and `/embed`.                                                                                                                                      |

---

## Contributing

1. Review the [implementation plan](plan/feature-lastfm-widget-1.md) and existing exemplars in `src/render/`, `src/service/recent.ts`, and `tests/helpers/` (`FakeClock`, `FakeStore`, `service-fixture.ts`, `render-fixture.ts`).
2. Keep renderers pure (accepting `WidgetData | null` and `WidgetOptions` without network or storage side effects) and inject clock/store/provider dependencies for deterministic testing.
3. Ensure `npm run verify` and `node scripts/check-bundle.mjs` pass cleanly before committing.

---

## License

This repository is a private project (`"private": true` in `package.json`).

- **Bundled Font**: `assets/fonts/NotoSansCJKjp-Regular.otf` is distributed under the [SIL Open Font License, Version 1.1](assets/fonts/OFL.txt).
- **Third-Party Software**: See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for direct runtime dependency licences (`MIT`, `MPL-2.0`) and font provenance metadata.
