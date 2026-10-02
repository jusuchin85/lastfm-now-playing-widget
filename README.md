# lastfm-now-playing-widget

Configurable Last.fm now-playing and recent-history widgets for profile pages and websites.

The foundations for [#1](https://github.com/jusuchin85/lastfm-now-playing-widget/issues/1) are implemented: pinned tooling, shared data contracts, strict query/environment validation, synthetic fixtures, an in-memory test store and the licensed Noto font. There is no runnable widget or HTTP service yet.

See the [implementation plan](plan/feature-lastfm-widget-1.md) for progress and the remaining Last.fm integration, SVG/PNG renderers, live HTML widget and platform compatibility work. AniList image support remains unverified.

## Development

Use Node.js 24 and npm 11.6.2. Install the locked dependencies and run the foundation checks:

```sh
npm ci
npm run lint
npm run typecheck
npm run test:unit
npm run build
```

These checks need no Last.fm or Redis credentials. Unit tests use invented listening metadata and block outbound fetches and socket connections. Redis integration and browser suites have separate configurations; they are not part of the current foundation checks.

The `dev`, `test:redis`, `test:e2e` and `smoke` scripts require entry points or suites from later phases. `verify` also runs the later E2E suite, so it is not yet the Phase 1 completion command.

## Module and configuration boundaries

Server modules compile into `dist/`; browser/shared modules compile into `public/assets/`. Both output directories are ignored by Git. The browser TypeScript project uses an explicit file list, `composite` and `noResolve` to reject server-source and server-dependency imports before emission.

`loadConfig()` accepts an injected environment and validates required settings without making network requests. It defaults `SERVICE_ENABLED` to `false`, but still rejects missing required configuration. `.env.example` documents the settings and deliberately contains no working credentials; `.env.local` and other secret-bearing environment files are ignored.

The operator must supply a rate-limit salt with at least 32 cryptographically random bytes. Validation checks its UTF-8 byte length, not its actual entropy.

## Font provenance

The unmodified `NotoSansCJKjp-Regular.otf` includes its original copyright metadata. Its complete [SIL Open Font License](assets/fonts/OFL.txt) and [pinned provenance](assets/fonts/provenance.json) accompany it.

The font test checks the exact byte length and upstream SHA-1 Git blob IDs for both the font and licence. It computes those identities explicitly because this local repository uses SHA-256 Git objects; a local `git hash-object` result is not directly comparable to the upstream SHA-1 ID.