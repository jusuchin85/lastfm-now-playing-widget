# Deployment and Operations Runbook

> **Important**: Keep `SERVICE_ENABLED=false` (or `MAINTENANCE_MODE=true`) until all Phase 6 (`#6`) gates — including the Last.fm API terms/attribution review (`TASK-021`), disposable Redis integration checks (`TEST-017`, `TEST-020`), Vercel preview bundle verification (`TEST-018`) and spend/usage alerts — are explicitly approved by the operator.

## 1. Required Environment Variables

Configure these variables in `.env.local` for authorised local development or in Vercel Project Settings for preview/production deployments. Never commit real credentials or `.env.local` files.

| Variable | Required | Description |
|---|---|---|
| `SERVICE_ENABLED` | Yes | Set to `"true"` only after all operator gates pass; defaults to `"false"`. |
| `MAINTENANCE_MODE` | Optional | Emergency kill-switch (`"true"` or `"false"`, default `"false"`). Immediately returns `503 SERVICE_DISABLED` on data routes without calling Last.fm or Redis. |
| `PUBLIC_BASE_URL` | Yes | Canonical origin (`https://...` in production, or `http://127.0.0.1:3000` locally) with no path, query, credentials or trailing slash. Used for snippet generation; the service never trusts the incoming `Host` header. |
| `LASTFM_API_KEY` | Yes | Last.fm API key (`16`–`128` printable non-whitespace characters). |
| `LASTFM_USER_AGENT` | Yes | Identifying User-Agent string sent only to Last.fm (`1`–`160` ASCII characters). |
| `UPSTASH_REDIS_REST_URL` | Yes | HTTPS endpoint for the shared Upstash Redis instance. Any deployment sharing a `LASTFM_API_KEY` must share the same Redis store so the 60/minute upstream budget is enforced globally. |
| `UPSTASH_REDIS_REST_TOKEN` | Yes | Bearer token for the Upstash Redis REST endpoint. |
| `RATE_LIMIT_SECRET` | Yes | Secret salt (`>= 32` UTF-8 bytes of cryptographically random data, e.g. `openssl rand -hex 32`) used to HMAC-hash client IP addresses before storing rate-limit keys. |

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
2. **Immediate kill-switch**: Set `MAINTENANCE_MODE=true` in Vercel environment variables and redeploy (or toggle via project configuration) to halt all Last.fm and Redis traffic immediately while keeping `/` and `/health` diagnostic responses explicit (`503 SERVICE_DISABLED`).
3. **Structured diagnostics**: Application logs emit metadata-free JSON (`event` code and HTTP `status` only) without usernames, track titles, IP addresses, stack traces or tokens.
