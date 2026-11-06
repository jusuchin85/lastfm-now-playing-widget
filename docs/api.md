# HTTP API and Route Reference

All routes support `GET` and `HEAD`. `HEAD` returns the same status code, headers and rate-limit headers without a response body. Any other HTTP method returns `405 Method Not Allowed` with `Allow: GET, HEAD`. Unknown paths return `404 Not Found`.

## Routes

| Route         | Content-Type                      | Framing             | Purpose                                                                                                                           |
| ------------- | --------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `/`           | `text/html; charset=utf-8`        | `DENY`              | Web configurator with explicit-submit PNG preview and copyable snippets.                                                          |
| `/health`     | `application/json; charset=utf-8` | `DENY`              | Process/configuration readiness check (`200` when enabled, `503` when disabled or misconfigured). Never queries Last.fm or Redis. |
| `/api/recent` | `application/json; charset=utf-8` | `DENY`              | Normalised `WidgetData` JSON for `user` and optional `count`.                                                                     |
| `/widget.svg` | `image/svg+xml; charset=utf-8`    | `DENY`              | Self-contained SVG snapshot using local outlined glyph paths.                                                                     |
| `/widget.png` | `image/png`                       | `DENY`              | Native 2x PNG snapshot rasterised from the same SVG layout.                                                                       |
| `/embed`      | `text/html; charset=utf-8`        | `frame-ancestors *` | Server-rendered accessible HTML widget with visible-page live polling.                                                            |

## Query Parameters

Request URLs exceeding `2048` characters (`request.originalUrl.length > 2048`) are rejected on all paths with `414 URI Too Long` (`code: "INVALID_REQUEST"`) before route or method dispatch. On `/api/recent`, `/widget.svg`, `/widget.png` and `/embed`, query validation runs before maintenance-mode or configuration gates: URLs containing whitespace, backslashes (`\`) or `#` fragments, duplicate or unknown query parameters, or invalid parameter values are rejected with `400 Bad Request` (`code: "INVALID_REQUEST"`).

| Parameter | Routes                                                | Default      | Allowed Values                                                                                                                                                                                                                                                                        |
| --------- | ----------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user`    | `/api/recent`, `/widget.svg`, `/widget.png`, `/embed` | _(required)_ | Last.fm username (`1`–`64` ASCII characters matching `^[A-Za-z0-9_-]{1,64}$`; validated verbatim without trimming or lowercasing, and leading `-` or `_` are permitted). Cache and lock keys normalise `user` to lowercase internally so casing variants share one upstream snapshot. |
| `count`   | `/api/recent`, `/widget.svg`, `/widget.png`, `/embed` | `10`         | Base-10 integer `1`–`20` matching `^[0-9]+$` whose numeric value is in `1..20` (decimal strings with leading zeroes such as `05` are accepted). Represents completed scrobbles in addition to any current track.                                                                      |
| `theme`   | `/widget.svg`, `/widget.png`, `/embed`                | `dark`       | `dark` or `light`. Rejected as unknown on `/api/recent`.                                                                                                                                                                                                                              |
| `width`   | `/widget.svg`, `/widget.png`, `/embed`                | `600`        | `320`, `480`, `600` or `800` (logical CSS pixels). Rejected as unknown on `/api/recent`.                                                                                                                                                                                              |

## Response Contracts

### `GET /api/recent` (`200 OK`)

```json
{
  "user": "demo",
  "profileUrl": "https://www.last.fm/user/demo",
  "state": "playing",
  "requestedCount": 10,
  "fetchedAt": "2026-10-01T00:00:00.000Z",
  "freshUntil": "2026-10-01T00:00:30.000Z",
  "expiresAt": "2026-10-01T00:05:00.000Z",
  "warning": null,
  "nowPlaying": {
    "title": "Track Title",
    "artist": "Artist Name",
    "album": "Album Title",
    "url": "https://www.last.fm/music/Artist/_/Track",
    "artworkDataUrl": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
  },
  "lastSeenPlaying": null,
  "recentTracks": [
    {
      "title": "Previous Track",
      "artist": "Artist Name",
      "album": "",
      "url": "https://www.last.fm/music/Artist/_/Previous",
      "playedAt": "2026-09-30T23:55:00.000Z"
    }
  ]
}
```

- `state` is one of `"playing"`, `"idle"`, `"empty"` or `"stale"` on `200 OK` JSON responses.
- `nowPlaying` and `lastSeenPlaying` are `Track | null` (`{ title, artist, album, url, artworkDataUrl? }`), where an absent album is `""` (empty string, never `null`), `playedAt` is not present, and `artworkDataUrl` is omitted when absent or set to a validated `data:image/png;base64,...` or `data:image/jpeg;base64,...` string (`<= 64 KiB` raw image bytes fetched server-side from `https://lastfm.freetls.fastly.net/i/u/...` for the active track). Each entry in `recentTracks` is a `PlayedTrack` (`{ title, artist, album, url, playedAt }`) with an ISO-8601 UTC `playedAt` timestamp.
- When `state === "stale"`, `nowPlaying` is `null`, any previously active track is placed in `lastSeenPlaying` (rendered under `"Last seen playing"`), `recentTracks` retains only completed scrobbles, and `warning` is `"Saved listening data is stale; current playback is unconfirmed."` (otherwise `warning` is `null`).
- Unavailable data never returns `200 OK` on `/api/recent`, `/widget.svg` or `/widget.png`; it returns a non-2xx JSON error envelope.

### Error Envelope (`4xx` / `5xx` JSON)

All non-2xx responses across all routes return `application/json; charset=utf-8` with `Cache-Control: no-store`, except valid `GET`/`HEAD` requests on `/embed` that fail downstream with `429`, `500`, `502` or `503` (which return an accessible HTML unavailable card while preserving the HTTP status code and `Retry-After` header):

```json
{
  "error": {
    "code": "UPSTREAM_UNAVAILABLE",
    "message": "Listening data is temporarily unavailable.",
    "retryAfterSeconds": 45
  }
}
```

| Status | `error.code`                | Cause                                                                                                                                                                                                                                                          |
| ------ | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | `INVALID_REQUEST`           | Missing, malformed, out-of-range, duplicate or unknown query parameters, or whitespace/backslash/`#` in the request URL.                                                                                                                                       |
| `404`  | `NOT_FOUND`                 | Unknown route path.                                                                                                                                                                                                                                            |
| `405`  | `METHOD_NOT_ALLOWED`        | HTTP method other than `GET` or `HEAD`.                                                                                                                                                                                                                        |
| `414`  | `INVALID_REQUEST`           | Request URL exceeds `2048` characters.                                                                                                                                                                                                                         |
| `429`  | `CLIENT_RATE_LIMITED`       | Client IP sliding-window limit exceeded (`120` requests per `60s`; includes `Retry-After` and `retryAfterSeconds`).                                                                                                                                            |
| `500`  | `RENDER_LIMIT_EXCEEDED`     | Rendered output exceeded the `2 MiB` byte limit.                                                                                                                                                                                                               |
| `500`  | `INTERNAL_ERROR`            | Unexpected runtime failure or text that cannot be encoded safely.                                                                                                                                                                                              |
| `502`  | `UPSTREAM_INVALID_RESPONSE` | Malformed, redirected, oversized (`> 1 MiB`) or unrecognised Last.fm response, including Last.fm user/privacy error codes (`error: 6` user not found, `error: 17` login required / private profile). Terminal error; discards retained cache for that user.    |
| `503`  | `UPSTREAM_UNAVAILABLE`      | Last.fm rate limit (`429` / `error: 29`), Last.fm timeout or `5xx` (`error: 11`, `16`), upstream budget exhaustion (`60` attempts/min), or single-flight lock contention when no usable retained cache exists. Includes `Retry-After` and `retryAfterSeconds`. |
| `503`  | `SERVICE_UNAVAILABLE`       | `SERVICE_ENABLED=false`, startup configuration failure, Last.fm operator key error (`error: 4`, `10`, `26`), or Upstash Redis unavailability/timeout.                                                                                                          |

Valid `/embed` requests encountering `429`, `500`, `502` or `503` render an accessible HTML unavailable card (`data-state="unavailable"`) while preserving the real HTTP status code and `Retry-After` header.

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
- **Single-flight refresh lock**: 5-second owner-checked lease per username, with contenders polling Redis every 250 ms for up to 4.5 seconds before falling back to retained stale data (`<= 5 minutes` old) or `503 UPSTREAM_UNAVAILABLE`.
