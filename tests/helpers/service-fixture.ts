import { type AppConfig, loadConfig } from "../../src/config.js";
import { normaliseRecentTracks } from "../../src/lastfm/normalise.js";
import type { Snapshot } from "../../src/shared/model.js";
import { getLastfmFixture } from "../fixtures/lastfm.js";
import { FakeClock } from "./fake-clock.js";

export function serviceConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    ...loadConfig({
      SERVICE_ENABLED: "true",
      LASTFM_API_KEY: "synthetic-api-key",
      UPSTASH_REDIS_REST_URL: "https://redis.example",
      UPSTASH_REDIS_REST_TOKEN: "synthetic-redis-token",
      RATE_LIMIT_SALT: "synthetic-salt-not-for-production!".repeat(2),
      CACHE_NAMESPACE: "fixture-v1",
      PUBLIC_BASE_URL: "https://widget.example",
    }),
    ...overrides,
  };
}

export function syntheticSnapshot(
  clock = new FakeClock(),
  user = "demo",
  state: "playing" | "idle" | "empty" = "playing",
): Snapshot {
  return normaliseRecentTracks(getLastfmFixture(state), user, clock.now());
}
