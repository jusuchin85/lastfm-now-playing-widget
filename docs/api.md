# HTTP API and Route Reference

All routes support `GET` and `HEAD`. `HEAD` returns the same status code, headers and rate-limit headers without a response body. Any other HTTP method returns `405 Method Not Allowed` with `Allow: GET, HEAD`. Unknown paths return `404 Not Found`.

## Routes

| Route | Content-Type | Framing | Purpose |
|---|---|---|---|
| `/` | `text/html; charset=utf-8` | `DENY` | Web configurator with explicit-submit PNG preview and copyable snippets. |
| `/health` | `application/json; charset=utf-8` | `DENY` | Process/configuration readiness check (`200` when enabled, `503` when disabled or misconfigured). Never queries Last.fm or Redis. |
| `/api/recent` | `application/json; charset=utf-8` | `DENY` | Normalised `WidgetData` JSON for `user` and optional `count`. |
| `/widget.svg` | `image/svg+xml; charset=utf-8` | `DENY` | Self-contained SVG snapshot using local outlined glyph paths. |
| `/widget.png` | `image/png` | `DENY` | Native 2x PNG snapshot rasterised from the same SVG layout. |
| `/embed` | `text/html; charset=utf-8` | `frame-ancestors *` | Server-rendered accessible HTML widget with visible-page live polling. |

## Query Parameters

Query validation runs before maintenance-mode or configuration gates on `/api/recent`, `/widget.svg`, `/widget.png` and `/embed`. Duplicate or unknown query parameters, empty values, raw query strings exceeding 512 bytes, and percent-encoded control bytes (`%00`–`%1F`, `%7F`) are rejected with `400 Bad Request`.

| Parameter | Routes | Default | Allowed Values |
|---|---|---|---|
| `user` | `/api/recent`, `/widget.svg`, `/widget.png`, `/embed` | *(required)* | Trimmed Last.fm username (`1`–`64` characters, `[A-Za-z0-9_-]`, cannot start with `-` or `_`, normalised to lowercase). |
| `count` | `/api/recent`, `/widget.svg`, `/widget.png`, `/embed` | `10` | Base-10 integer `1`–`20` (`[1-9]` or `[12][0-9]`). Represents completed scrobbles in addition to any current track. |
| `theme` | `/widget.svg`, `/widget.png`, `/embed` | `dark` | `dark` or `light`. Rejected as unknown on `/api/recent`. |
| `width` | `/widget.svg`, `/widget.png`, `/embed` | `600` | `320`, `480`, `600` or `800` (logical CSS pixels). Rejected as unknown on `/api/recent`. |

## Response Contracts

### `GET /api/recent` (`200 OK`)

```json
{
  "user": "demo",
  "profileUrl": "https://www.last.fm/user/demo",
  "state": "playing",
  "fetchedAt": "2026-10-01T00:00:00.000Z",
  "freshUntil": "2026-10-01T00:00:30.000Z",
  "expiresAt": "2026-10-01T00:05:00.000Z",
  "nowPlaying": {
    "name": "Track Title",
    "artist": "Artist Name",
    "album": "Album Title",
    "url": "https://www.last.fm/music/Artist/_/Track",
    "playedAt": null
  },
  "recentTracks": [
    {
      "name": "Previous Track",
      "artist": "Artist Name",
      "album": null,
      "url": "https://www.last.fm/music/Artist/_/Previous",
      "playedAt": "2026-09-30T23:55:00.000Z"
    }
  ]
}
```

- `state` is one of `"playing"`, `"idle"`, `"empty"` or `"stale"` on `200 OK` JSON responses. When `state === "stale"`, `nowPlaying` is `null` and any previously active track is demoted to the head of `recentTracks` with `playedAt: null` (`Last seen playing` in rendered views).
- Unavailable data never returns `200 OK` on `/api/recent`, `/widget.svg` or `/widget.png`; it returns a non-2xx JSON error envelope.

### Error Envelope (`4xx` / `5xx` JSON)

All non-2xx responses on `/health`, `/api/recent`, `/widget.svg` and `/widget.png`, plus `400`/`404`/`405` on `/embed`, return `application/json; charset=utf-8` with `Cache-Control: no-store`:

```json
{
  "error": {
    "code": "UPSTREAM_UNAVAILABLE",
    "message": "Last.fm listening data is temporarily unavailable. Try again shortly.",
    "retryAfterSeconds": 45
  }
}
```

| Status | `error.code` | Cause |
|---|---|---|
| `400` | `INVALID_REQUEST` | Missing, malformed, out-of-range, duplicate or unknown query parameters. |
| `404` | `NOT_FOUND` | Unknown route path. |
| `404` | `USER_NOT_FOUND` | Last.fm reported that the requested username does not exist (`error: 6`). |
| `403` | `PROFILE_PRIVATE` | Last.fm reported that recent listening data is private (`error: 17`). |
| `405` | `METHOD_NOT_ALLOWED` | HTTP method other than `GET` or `HEAD`. |
| `429` | `RATE_LIMITED` | Client IP sliding-window limit exceeded (includes `Retry-After`). |
| `503` | `SERVICE_DISABLED` | `MAINTENANCE_MODE=true` or `SERVICE_ENABLED=false`. |
| `503` | `CONFIGURATION_ERROR` | Missing or invalid server configuration. |
| `503` | `UPSTREAM_UNAVAILABLE` | Last.fm timeout, 5xx, 429, upstream budget exhaustion or Redis failure. |
| `503` | `RENDER_LIMIT_EXCEEDED` | Rendered output exceeded byte limits (`2 MiB`) or text could not be encoded safely. |

Valid `/embed` requests encountering `403`, `404` (`USER_NOT_FOUND`), `429` or `503` render an accessible HTML unavailable card while preserving the real HTTP status code and `Retry-After` header.

## Caching, ETags and Security Headers

- **JSON, HTML, stale images and all errors**: `Cache-Control: no-store`.
- **Fresh, cacheable SVG/PNG snapshots** (with `>= 1` whole second remaining before `freshUntil` after rendering completes):
  - `Cache-Control: public, max-age=0, must-revalidate`
  - `Vercel-CDN-Cache-Control: public, s-maxage=<remainingWholeSeconds>, stale-while-revalidate=0`
  - Strong `ETag: "<sha256-hex>"` over the final rendered bytes, with `304 Not Modified` support via `If-None-Match`.
- **Static assets (`/widget.css`, `/site.css`, `/assets/*`)**: `Cache-Control: public, max-age=0, must-revalidate`.
- **Security headers**: Every route sends `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: geolocation=(), microphone=(), camera=(), interest-cohort=()`, `Cross-Origin-Resource-Policy: cross-origin` and a route-specific Content Security Policy (`frame-ancestors 'none'` everywhere except `/embed`, which uses `frame-ancestors *`).

## Rate Limits and Shared Coordination

- **Client limiter**: 120 origin requests per 60-second sliding window per HMAC-SHA256 hashed client address (`x-vercel-forwarded-for` in Vercel runtime; socket peer locally).
- **Upstream Last.fm budget**: 60 upstream attempts per 60-second sliding window per configured `LASTFM_API_KEY`, shared across instances in Redis.
- **Single-flight refresh lock**: 8-second owner-checked lease per username, with up to 1.8 seconds of jittered contender polling before falling back to retained stale data (`<= 5 minutes` old) or `503`.
