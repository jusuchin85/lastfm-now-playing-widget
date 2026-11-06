# Deployment and Operations Runbook

> **Release Readiness (`TASK-023` / `TEST-021`, 2026-11-06)**: Production is deployed at `https://lastfm-now-playing-widget.vercel.app` via `.github/workflows/deploy-vercel.yml`, verified by `npm run test:redis` (`TEST-017`, `TEST-020`), `node scripts/check-bundle.mjs --require-vercel-output` (`TEST-018`), `npm run smoke` (`TASK-021`), and live profile checks on `https://github.com/jusuchin85` and `https://anilist.co/user/jusuchin85/` (`TASK-022` / `TEST-019`). Set `SERVICE_ENABLED=false` immediately if you need to pause all Last.fm and Redis traffic.

## Release Readiness Sign-Off (`TASK-023` / `TEST-021`, `2026-11-06`)

| Gate (`TEST-021`)                                       | Status   | Non-Secret Record (`2026-11-06`)                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Last.fm terms & attribution decision**                | Resolved | Approved by @jusuchin85 (`#6`): non-commercial personal/public widget scope; visible `Data from Last.fm` attribution on every SVG, PNG, and HTML surface; SVG and PNG embed snippets wrap the whole image in a Last.fm profile link while the HTML embed provides Last.fm profile and per-track links; single active-track static inline cover art (`<= 64 KiB`); `60/min` global API budget. |
| **Platform claims matched to recorded checks**          | Verified | Reconciled in [`docs/compatibility.md`](compatibility.md) (`github-svg` on live GitHub profile, `github-png` via GitHub GFM/Camo preview, `anilist-markdown-png` on live AniList profile, and untested AniList variants retained as `experimental: true`).                                                                                                                                    |
| **Rate limits, global cooldowns & maintenance switch**  | Verified | Verified via `tests/unit/ratelimit.test.ts` (`TEST-009`), disposable Upstash Redis suites (`npm run test:redis`, `TEST-017`, `TEST-020`), and `SERVICE_ENABLED` fail-closed gate checks (`TEST-014`).                                                                                                                                                                                         |
| **Vercel & Upstash Redis spend/usage controls**         | Verified | Operator-configured in Vercel Project Settings and Upstash Redis console (`CACHE_NAMESPACE=prod`, free-tier/usage caps active) on `2026-11-06` prior to enabling public traffic.                                                                                                                                                                                                              |
| **Secret-backed verification checks executed**          | Verified | `npm run test:redis` passed against the dedicated disposable Upstash database (`TEST_UPSTASH_REDIS_REST_URL`), and `npm run smoke` passed against `https://lastfm-now-playing-widget.vercel.app` (`TASK-020`, `TASK-021`).                                                                                                                                                                    |
| **Zero tracked secrets or personal listening fixtures** | Verified | Offline fixtures (`tests/fixtures/lastfm.ts`) use synthetic data only; `.env.local` is gitignored; `node scripts/check-bundle.mjs` verified zero secret references in compiled browser assets.                                                                                                                                                                                                |
| **Explicit operator publication approval**              | Approved | Explicitly approved by @jusuchin85 on `2026-11-06` to set `SERVICE_ENABLED=true` on `https://lastfm-now-playing-widget.vercel.app` and publish the live widget on `https://github.com/jusuchin85` and `https://anilist.co/user/jusuchin85/`.                                                                                                                                                  |

## 1. Required Environment Variables

Configure these variables in `.env.local` for authorised local development or in Vercel Project Settings for preview/production deployments. Missing or invalid required values cause `loadConfig()` to fail closed so `/health` and data routes return `503 SERVICE_UNAVAILABLE`. Never commit real credentials or `.env.local` files.

| Variable                   | Required | Description                                                                                                                                                                                                                                                                        |
| -------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SERVICE_ENABLED`          | Optional | `"true"` or `"false"` (defaults to `"false"`). Set to `"true"` only after all operator gates pass; when `"false"`, `/health` and data routes return `503 SERVICE_UNAVAILABLE` without calling Last.fm or Redis, while `/` remains readable.                                        |
| `PUBLIC_BASE_URL`          | Yes      | Canonical origin (`https://...` in production/preview, `http://127.0.0.1:3000` in development, or `http://127.0.0.1:3100` in test) with no path, query, fragment, credentials or trailing slash. Used for snippet generation; the service never trusts the incoming `Host` header. |
| `LASTFM_API_KEY`           | Yes      | Non-empty Last.fm API key. Never logged or exposed to clients.                                                                                                                                                                                                                     |
| `UPSTASH_REDIS_REST_URL`   | Yes      | `https://` endpoint for the shared Upstash Redis instance without credentials or fragment. Any deployment sharing a `LASTFM_API_KEY` must share the same Redis store so the 60/minute upstream budget is enforced globally.                                                        |
| `UPSTASH_REDIS_REST_TOKEN` | Yes      | Bearer token for the Upstash Redis REST endpoint.                                                                                                                                                                                                                                  |
| `RATE_LIMIT_SALT`          | Yes      | Secret salt (`>= 32` UTF-8 bytes of cryptographically random data, e.g. `openssl rand -hex 32`) used to HMAC-SHA256 hash client IP addresses before storing rate-limit keys.                                                                                                       |
| `CACHE_NAMESPACE`          | Yes      | Key namespace prefix (`1`–`64` lowercase ASCII characters matching `[a-z0-9_-]`, e.g. `prod` or `local-dev`) isolating snapshot, lock and rate-limit keys in Redis.                                                                                                                |

### Dedicated Disposable Redis Test Variables (`npm run test:redis`)

Real Redis integration tests (`tests/redis/*.test.ts`) require separate disposable credentials and refuse to run if `TEST_UPSTASH_REDIS_REST_URL` matches `UPSTASH_REDIS_REST_URL`:

- `TEST_UPSTASH_REDIS_REST_URL`
- `TEST_UPSTASH_REDIS_REST_TOKEN`

## 2. Build and Bundle Verification

Run the local verification suite before any preview or production deployment:

```sh
npm ci
npm run verify
node scripts/check-bundle.mjs
```

`scripts/check-bundle.mjs` verifies that:

- `vercel.json` configures `framework: "express"`, `git.deploymentEnabled: false`, `src/index.ts` with `maxDuration: 15` and `includeFiles: "assets/fonts/**"`, and revalidating `Cache-Control: public, max-age=0, must-revalidate` headers on `/widget.css`, `/site.css` and `/assets/*`.
- `assets/fonts/NotoSansCJKjp-Regular.otf` matches the pinned upstream Git blob SHA-1 (`f56224957fb13a81b4c14bac34f2f058a017f9fb`).
- `public/` contains compiled browser modules and stylesheets with zero server-only imports (`node:*`, `express`, `@upstash/redis`, `@resvg/resvg-js`, `fontkit`), zero `.ts` or `.map` files, and zero secret environment references.
- When `.vercel/output` is present (or `--require-vercel-output` is passed), the packaged Node 24 function includes both `assets/fonts/NotoSansCJKjp-Regular.otf` and the Linux `@resvg/resvg-js` native binding (`resvgjs.linux-*.node`).

## 3. Deploying to Vercel (Git SHA-256 Repository)

Because this repository uses Git's `sha256` object format (`extensions.objectformat=sha256`), Vercel's built-in GitHub webhook cloner fails at the initial `git clone` step (`There was a permanent problem cloning the repo`). To bypass Vercel's SHA-1-only Git cloner:

1. **Disable Vercel's Git auto-cloner**:
   - `vercel.json` sets `"git": { "deploymentEnabled": false }`.
   - In the Vercel Dashboard (**Project Settings → Git**), click **Disconnect** on the connected Git Repository if Vercel continues attempting webhook clones prior to reading `vercel.json`.
2. **Configure GitHub Actions repository secrets** (**GitHub Repository → Settings → Secrets and variables → Actions → New repository secret**):
   - `VERCEL_TOKEN`: Create a token in [Vercel Account Settings → Tokens](https://vercel.com/account/tokens).
   - `VERCEL_ORG_ID`: Your Vercel Team/Personal ID (`team_...`) from **Vercel Team Settings → General** (or `.vercel/project.json` after running `gh cfs -- npx vercel@65.8.0 link`).
   - `VERCEL_PROJECT_ID`: Your Vercel Project ID (`prj_...`) from **Vercel Project Settings → General** (or `.vercel/project.json`).
3. **Automated prebuilt deployments (`.github/workflows/deploy-vercel.yml`, approved 2026-11-06)**:
   - GitHub Actions (`actions/checkout@v7.0.1`) natively checks out this SHA-256 repository on `ubuntu-24.04`, runs the full verification gate (`npm run verify`), runs `vercel pull` (ensuring `settings.framework = "express"` in `.vercel/project.json`) and `vercel build`, verifies the packaged `.vercel/output` bundle via `node scripts/check-bundle.mjs --require-vercel-output` (`TEST-018`), and uploads the prebuilt bundle directly via `vercel deploy --prebuilt` (preview for same-repository pull requests; production for `main` pushes or manual `workflow_dispatch`). Runtime public traffic remains gated behind `SERVICE_ENABLED=false` in Vercel environment variables until Phase 6 (`#6`) operator sign-off.

## 4. Operational Safeguards and Emergency Response

1. **Billing and spend alerts**: Configure Vercel spend management/usage alerts and Upstash Redis command/bandwidth alerts before enabling `SERVICE_ENABLED=true`. Application rate limits bound Last.fm API calls (`60/min`) and per-IP origin requests (`120/min`), not total platform billing under distributed abuse.
2. **Immediate kill-switch**: Set `SERVICE_ENABLED=false` in Vercel environment variables and redeploy (or toggle via project configuration) to halt all Last.fm and Redis traffic immediately while keeping `/` readable and returning `503 SERVICE_UNAVAILABLE` on `/health` and data routes.
3. **Structured diagnostics**: Application logs emit metadata-free JSON (`event` code and HTTP `status` only) without usernames, track titles, IP addresses, stack traces or tokens.
