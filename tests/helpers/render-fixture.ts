import type { WidgetData } from '../../src/shared/model.js'
import { WIDGET_THEMES, WIDGET_WIDTHS } from '../../src/shared/options.js'
import type { DisplayStateName } from '../../src/shared/presentation.js'
import { FIXED_TIME } from './fake-clock.js'
import { syntheticSnapshot } from './service-fixture.js'

export const RENDER_TIME = Date.parse(FIXED_TIME)
export const RENDER_STATES = [
  'playing',
  'idle',
  'empty',
  'stale',
  'unavailable',
] as const
export const RENDER_CASES = RENDER_STATES.flatMap((state) =>
  WIDGET_THEMES.flatMap((theme) =>
    WIDGET_WIDTHS.flatMap((width) =>
      [1, 10, 20].map((count) => ({
        state,
        options: { user: 'demo', count, width, theme },
      })),
    ),
  ),
)

export function playingWidget(
  count = 10,
): Extract<WidgetData, { state: 'playing' }> {
  const snapshot = syntheticSnapshot()
  if (snapshot.nowPlaying === null) {
    throw new Error(
      'The playing fixture must contain a provider-marked current track.',
    )
  }
  return {
    user: snapshot.user,
    profileUrl: `https://www.last.fm/user/${snapshot.user}`,
    requestedCount: count,
    state: 'playing',
    nowPlaying: snapshot.nowPlaying,
    lastSeenPlaying: null,
    recentTracks: snapshot.recentTracks.slice(0, count),
    fetchedAt: snapshot.fetchedAt,
    freshUntil: snapshot.freshUntil,
    expiresAt: snapshot.expiresAt,
    warning: null,
  }
}

export function displayFixture(
  state: DisplayStateName,
  count = 10,
): WidgetData | null {
  const playing = playingWidget(count)
  switch (state) {
    case 'playing':
      return playing
    case 'idle':
      return { ...playing, state, nowPlaying: null }
    case 'empty':
      return { ...playing, state, nowPlaying: null, recentTracks: [] }
    case 'stale':
      return {
        ...playing,
        state,
        nowPlaying: null,
        lastSeenPlaying: playing.nowPlaying,
        warning: 'The saved listening history is stale.',
      }
    case 'unavailable':
      return null
  }
}
