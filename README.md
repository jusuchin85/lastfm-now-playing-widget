# lastfm-now-playing-widget

Configurable Last.fm now-playing and recent-history widgets for profile pages and websites.

The foundations for [#1](https://github.com/jusuchin85/lastfm-now-playing-widget/issues/1) and the shared data layer for [#2](https://github.com/jusuchin85/lastfm-now-playing-widget/issues/2) are implemented locally. They include strict query/environment validation, bounded Last.fm access, Redis-backed snapshots, refresh ownership, request budgets and synthetic tests. There is no runnable widget or HTTP service yet.

See the [implementation plan](plan/feature-lastfm-widget-1.md) for progress and the remaining SVG/PNG renderers, live HTML widget, real-service verification and platform compatibility work. AniList image support remains unverified.

## Development

Use Node.js 24 and npm 11.6.2. Install the locked dependencies and run the current checks:

```sh
npm ci
npm run lint
npm run typecheck
npm run test:unit
npm run build
```

These checks need no real Last.fm or Redis credentials. Unit tests use invented listening metadata, fake clocks and shared in-memory store clients. Provider and Redis adapter tests use synthetic HTTP responses and the installed SDK; unit setup blocks live fetches and socket connections. These tests do not execute Redis Lua or establish real distributed-store behaviour. Redis integration and browser suites remain separate, later-phase checks.

The `dev`, `test:redis`, `test:e2e` and `smoke` scripts require entry points or suites from later phases. `verify` also runs the later E2E suite, so it is not yet the current phase-completion command.

## Data-layer behaviour

`getWidgetData()` validates the original request URL, applies the client limit and obtains a shared snapshot before selecting the requested history count. The default is ten completed scrobbles in addition to any current track. Count, theme, width and format do not partition the snapshot cache.

Snapshots default to 30 seconds of freshness and at most five minutes of retention from the successful fetch. Upstream cache directives can shorten or prohibit reuse. Stale output never labels a track as currently playing, and a failed refresh never renews the original timestamps. Terminal provider errors discard retained history; a non-cacheable success serves only its initiating request.

Owner-checked locks coordinate refreshes across instances. The upstream budget permits at most 60 attempts per rolling minute per operator API key, including failed attempts; the client budget permits 120 origin requests per rolling minute per HMAC-hashed address. These are application limits, not vendor-approved capacity guarantees. Deployments using the same API key must share its Redis budget store. In Vercel context, only the provider-supplied `x-vercel-forwarded-for` identity is eligible; local requests use the socket peer. Unknown production identities share one limited bucket, and image proxies can group legitimate requests behind one address.

Last.fm requests have a four-second deadline and a one-MiB decoded-body limit. Redis operations have a one-second deadline and fail closed. The Redis adapter uses the SDK's command encoding with fixed-endpoint middleware because the pinned SDK's default HTTP transport cannot disable redirects. The middleware makes one request without redirects or retries and validates replies before use; it never falls back to the default transport.

## Module and configuration boundaries

Server modules compile into `dist/`; browser/shared modules compile into `public/assets/`. Both output directories are ignored by Git. The browser TypeScript project uses an explicit file list, `composite` and `noResolve` to reject server-source and server-dependency imports before emission.

`loadConfig()` accepts an injected environment and validates required settings without making network requests. It defaults `SERVICE_ENABLED` to `false`, but still rejects missing required configuration. `.env.example` documents the settings and deliberately contains no working credentials; `.env.local` and other secret-bearing environment files are ignored.

The operator must supply a rate-limit salt with at least 32 cryptographically random bytes. Validation checks its UTF-8 byte length, not its actual entropy.

## Font provenance

The unmodified `NotoSansCJKjp-Regular.otf` includes its original copyright metadata. Its complete [SIL Open Font License](assets/fonts/OFL.txt) and [pinned provenance](assets/fonts/provenance.json) accompany it.

The font test checks the exact byte length and upstream SHA-1 Git blob IDs for both the font and licence. It computes those identities explicitly because this local repository uses SHA-256 Git objects; a local `git hash-object` result is not directly comparable to the upstream SHA-1 ID.