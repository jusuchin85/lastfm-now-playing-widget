# Security Policy

## Supported Versions

Security updates are applied to the latest `main` branch and the current `0.1.x` release line.

| Version | Supported |
| ------- | --------- |
| `0.1.x` | Yes       |
| `< 0.1` | No        |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.**

Instead, please report vulnerabilities privately through [GitHub Private Vulnerability Reporting](https://github.com/jusuchin85/lastfm-now-playing-widget/security/advisories/new).

When submitting a report, please include:

- The affected route, module, or configuration surface (for example `/widget.svg`, `/embed`, `src/lastfm/client.ts`, or `.github/workflows/`).
- Step-by-step reproduction instructions or a minimal proof-of-concept request.
- The potential security impact (for example SSRF, XSS, rate-limit bypass, or credential exposure).

### Response Targets

- **Initial acknowledgement**: within 72 hours.
- **Triage and status update**: within 7 days.
- **Coordinated disclosure**: once a fix is verified and merged to `main`.

## Security Architecture & Built-In Controls

This project is designed to be self-hosted on public serverless infrastructure. The following controls are enforced by default and verified in CI:

1. **Server-Only Secret Isolation**:
   - `LASTFM_API_KEY`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, and `RATE_LIMIT_SALT` are accessed exclusively by server modules (`src/config.ts`).
   - `tsconfig.browser.json` enforces `"noResolve": true` restricted to `src/browser/**` and `src/shared/**`, and `scripts/check-bundle.mjs` scans compiled client assets in `public/` against forbidden server/secret patterns and verifies `.vercel/output/functions/api/index.func` bundle integrity.
2. **Cover-Art SSRF & Payload Validation (`src/lastfm/client.ts`, `src/shared/links.ts`)**:
   - Active-track cover-art fetches are restricted strictly to HTTPS (`443`) on Last.fm's official artwork CDN hosts (`lastfm.freetls.fastly.net`, `lastfm-img.freetls.fastly.net`, `lastfm-img2.akamaized.net`) under `/i/u/` with no credentials or custom ports.
   - HTTP redirects are rejected (`redirect: 'manual'` rejecting `3xx`), downloads are capped at `16 KiB` within the shared `4,000 ms` upstream deadline, and responses must match `image/png` or `image/jpeg` magic bytes.
   - `image/gif` and animated PNGs (`acTL` chunk) are rejected before base64 data-URI inlining (`<= 16 KiB` raw image cap).
3. **XSS, SVG Script Injection & Link Sanitisation (`src/render/`, `src/shared/markup.ts`, `src/http/headers.ts`)**:
   - All dynamic text and attributes are XML/HTML-escaped (`src/shared/markup.ts`, `src/render/svg.ts`).
   - SVG text is converted into outlined `<path>` vector geometry (`src/render/text.ts`) using the vendored `NotoSansCJKjp-Regular.otf` font so no external font or script resources are loaded.
   - External hrefs are validated to allow only `https://www.last.fm/` and `https://last.fm/` URLs (`src/shared/links.ts`).
   - Strict per-surface `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `X-Frame-Options: DENY` (on all routes except `/embed`) headers are set on every response (`src/http/headers.ts`).
4. **Atomic Rate Limiting, Upstream Budget & Kill-Switch (`src/storage/`, `src/service/`)**:
   - Client IP addresses are hashed with `RATE_LIMIT_SALT` using HMAC-SHA256 (`src/service/client-limit.ts`) so raw IPs are never stored in Redis keys.
   - Upstash Redis Lua scripts enforce per-IP (`120/min` across `/widget.svg`, `/widget.png`, `/api/recent`, and `/embed`) and global Last.fm upstream (`60/min`) sliding-window limits, plus single-flight refresh locks (`8,000 ms` owner-checked lease).
   - Setting `SERVICE_ENABLED=false` fails closed immediately before any Redis or Last.fm network call.
5. **CI/CD Supply-Chain Hardening (`.github/workflows/`)**:
   - GitHub Actions are pinned to full-length commit SHAs with minimal `contents: read` permissions, `persist-credentials: false`, and step-scoped deployment secrets.

## Self-Hosting Security Checklist

When deploying your own instance (see [`docs/deployment.md`](docs/deployment.md)):

- Never commit `.env` or `.env.local` files to version control.
- Generate a unique random `RATE_LIMIT_SALT` (`openssl rand -hex 32`).
- Configure spend/usage caps in your Vercel and Upstash Redis accounts.
- Keep `SERVICE_ENABLED=false` until your environment variables and spend controls are active, and set `SERVICE_ENABLED=false` and redeploy immediately if you need to pause all public traffic (runtime configuration is loaded once at startup in `src/index.ts`, so changing Vercel environment variables requires a redeployment to take effect).
