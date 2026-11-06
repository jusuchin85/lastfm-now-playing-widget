# Deployment and Operations Runbook

> **Important**: Keep `SERVICE_ENABLED=false` until all Phase 6 (`#6`) gates — including the Last.fm API terms/attribution review (`TASK-021`), disposable Redis integration checks (`TEST-017`, `TEST-020`), Vercel preview bundle verification (`TEST-018`) and spend/usage alerts — are explicitly approved by the operator.

## 1. Required Environment Variables

Configure these variables in `.env.local` for authorised local development or in Vercel Project Settings for preview/production deployments. Missing or invalid required values cause `loadConfig()` to fail closed so `/health` and data routes return `503 SERVICE_UNAVAILABLE`. Never commit real credentials or `.env.local` files.

| Variable | Required | Description |
|---|---|---|
| `SERVICE_ENABLED` | Optional | `"true"` or `"false"` (defaults to `"false"`). Set to `"true"` only after all operator gates pass; when `"false"`, `/health` and data routes return `503 SERVICE_UNAVAILABLE` without calling Last.fm or Redis, while `/` remains readable. |
| `PUBLIC_BASE_URL` | Yes | Canonical origin (`https://...` in production/preview, `http://127.0.0.1:3000` in development, or `http://127.0.0.1:3100` in test) with no path, query, fragment, credentials or trailing slash. Used for snippet generation; the service never trusts the incoming `Host` header. |
| `LASTFM_API_KEY` | Yes | Non-empty Last.fm API key. Never logged or exposed to clients. |
| `UPSTASH_REDIS_REST_URL` | Yes | `https://` endpoint for the shared Upstash Redis instance without credentials or fragment. Any deployment sharing a `LASTFM_API_KEY` must share the same Redis store so the 60/minute upstream budget is enforced globally. |
| `UPSTASH_REDIS_REST_TOKEN` | Yes | Bearer token for the Upstash Redis REST endpoint. |
| `RATE_LIMIT_SALT` | Yes | Secret salt (`>= 32` UTF-8 bytes of cryptographically random data, e.g. `openssl rand -hex 32`) used to HMAC-SHA256 hash client IP addresses before storing rate-limit keys. |
| `CACHE_NAMESPACE` | Yes | Key namespace prefix (`1`–`64` lowercase ASCII characters matching `[a-z0-9_-]`, e.g. `prod` or `local-dev`) isolating snapshot, lock and rate-limit keys in Redis. |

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
- `vercel.json` configures `src/index.ts` with `maxDuration: 15`, `includeFiles: "assets/fonts/**"`, and revalidating `Cache-Control: public, max-age=0, must-revalidate` headers on `/widget.css`, `/site.css` and `/assets/*`.
- `assets/fonts/NotoSansCJKjp-Regular.otf` matches the pinned upstream Git blob SHA-1 (`f56224957fb13a81b4c14bac34f2f058a017f9fb`).
- `public/` contains compiled browser modules and stylesheets with zero server-only imports (`node:*`, `express`, `@upstash/redis`, `@resvg/resvg-js`, `fontkit`), zero `.ts` or `.map` files, and zero secret environment references.
- When `.vercel/output` is present (or `--require-vercel-output` is passed), the packaged Node 24 function includes both `assets/fonts/NotoSansCJKjp-Regular.otf` and the Linux `@resvg/resvg-js` native binding (`resvgjs.linux-*.node`).

## 3. Operational Safeguards and Emergency Response

1. **Billing and spend alerts**: Configure Vercel spend management/usage alerts and Upstash Redis command/bandwidth alerts before enabling `SERVICE_ENABLED=true`. Application rate limits bound Last.fm API calls (`60/min`) and per-IP origin requests (`120/min`), not total platform billing under distributed abuse.
2. **Immediate kill-switch**: Set `SERVICE_ENABLED=false` in Vercel environment variables and redeploy (or toggle via project configuration) to halt all Last.fm and Redis traffic immediately while keeping `/` readable and returning `503 SERVICE_UNAVAILABLE` on `/health` and data routes.
3. **Structured diagnostics**: Application logs emit metadata-free JSON (`event` code and HTTP `status` only) without usernames, track titles, IP addresses, stack traces or tokens.
