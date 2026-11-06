import { describe, expect, it } from 'vitest'
import { WIDGET_WIDTHS } from '../../src/shared/options.js'
import {
  deriveDisplayState,
  FONT_SIZES,
  formatTrackMetadata,
  formatUtcTime,
  getCardDimensions,
  STATE_LABELS,
  THEME_PALETTES,
} from '../../src/shared/presentation.js'
import { FIXED_TIME } from '../helpers/fake-clock.js'
import {
  displayFixture,
  playingWidget,
  RENDER_TIME,
} from '../helpers/render-fixture.js'

describe('display freshness', () => {
  it.each(['playing', 'idle', 'empty', 'stale', 'unavailable'] as const)(
    'represents %s without fabricating listening activity',
    (state) => {
      const data = displayFixture(state)
      const display = deriveDisplayState(data, RENDER_TIME)
      expect(display.state).toBe(state)
      expect(display.label).toBe(STATE_LABELS[state])
      expect(display.nowPlaying !== null).toBe(state === 'playing')
      expect(display.lastSeenPlaying !== null).toBe(state === 'stale')
      expect(display.recentTracks).toEqual(data?.recentTracks ?? [])
      expect(display.fetchedAt).toBe(data?.fetchedAt ?? null)
    },
  )

  it('expires an active indicator at exactly freshUntil without mutating the input', () => {
    const data = Object.freeze(playingWidget())
    const deadline = Date.parse(data.freshUntil)
    expect(deriveDisplayState(data, deadline - 1).state).toBe('playing')
    const stale = deriveDisplayState(data, deadline)
    expect(stale).toMatchObject({
      state: 'stale',
      currentLabel: 'Last seen playing',
      nowPlaying: null,
      lastSeenPlaying: data.nowPlaying,
      fetchedAt: data.fetchedAt,
      freshUntil: data.freshUntil,
      expiresAt: data.expiresAt,
    })
    expect(stale.recentTracks).toEqual(data.recentTracks)
    expect(data.state).toBe('playing')
    expect(data.nowPlaying).not.toBeNull()
  })

  it('removes all listening activity at exactly expiresAt, retaining only its observation time', () => {
    const data = playingWidget()
    const deadline = Date.parse(data.expiresAt)
    expect(deriveDisplayState(data, deadline - 1).state).toBe('stale')
    for (const now of [deadline, deadline + 1, deadline + 300_000]) {
      expect(deriveDisplayState(data, now)).toMatchObject({
        state: 'unavailable',
        nowPlaying: null,
        lastSeenPlaying: null,
        recentTracks: [],
        fetchedAt: data.fetchedAt,
        message: 'Saved listening data has expired.',
      })
    }
  })

  it('does not invent a stale interval when retention ends with freshness', () => {
    const data = playingWidget()
    const nonCacheable = { ...data, expiresAt: data.freshUntil }
    expect(
      deriveDisplayState(nonCacheable, Date.parse(data.freshUntil)).state,
    ).toBe('unavailable')
  })

  it.each(['idle', 'empty'] as const)(
    'never promotes completed tracks from %s',
    (state) => {
      const display = deriveDisplayState(
        displayFixture(state),
        RENDER_TIME + 30_000,
      )
      expect(display.state).toBe('stale')
      expect(display.currentLabel).toBe('Stale activity')
      expect(display.nowPlaying).toBeNull()
      expect(display.lastSeenPlaying).toBeNull()
    },
  )

  it('does not make an explicitly stale result fresh again', () => {
    const data = displayFixture('stale')
    expect(deriveDisplayState(data, RENDER_TIME - 1)).toMatchObject({
      state: 'stale',
      nowPlaying: null,
      warning: 'The saved listening history is stale.',
    })
  })

  it('explains missing data without inventing a fetch time', () => {
    expect(deriveDisplayState(null, RENDER_TIME)).toMatchObject({
      state: 'unavailable',
      message: 'Listening data could not be loaded.',
      fetchedAt: null,
      freshUntil: null,
      expiresAt: null,
    })
  })

  it.each([
    { fetchedAt: 'invalid' },
    { freshUntil: FIXED_TIME },
    { expiresAt: FIXED_TIME },
  ])('rejects inconsistent timestamps: %j', (override) => {
    expect(() =>
      deriveDisplayState({ ...playingWidget(), ...override }, RENDER_TIME),
    ).toThrow(RangeError)
  })

  it.each([NaN, Infinity, -Infinity])('rejects an invalid clock: %s', (now) => {
    expect(() => deriveDisplayState(playingWidget(), now)).toThrow(RangeError)
  })
})

describe('fixed card geometry', () => {
  for (const width of WIDGET_WIDTHS) {
    it.each([1, 10, 20])(`reserves %i rows at ${width}px`, (count) => {
      const size = getCardDimensions(count, width)
      expect(size).toEqual({
        width,
        height: 240 + 60 * count,
        pixelWidth: width * 2,
        pixelHeight: (240 + 60 * count) * 2,
        contentWidth: width - 32,
        headerTop: 16,
        currentTop: 72,
        historyHeadingTop: 152,
        historyTop: 176,
        footerTop: 176 + 60 * count,
      })
      expect(size.pixelWidth * size.pixelHeight).toBeLessThanOrEqual(4_608_000)
    })
  }

  it.each([0, -1, 21, 1.5, NaN, Infinity])(
    'rejects invalid history capacity: %s',
    (count) => {
      expect(() => getCardDimensions(count, 600)).toThrow(RangeError)
    },
  )

  it.each([0, -320, 321, 1600, NaN, Infinity])(
    'rejects invalid width: %s',
    (width) => {
      expect(() => getCardDimensions(10, width)).toThrow(RangeError)
    },
  )
})

describe('text contracts', () => {
  it.each([
    [FIXED_TIME, '2026-10-01 00:00:00 UTC'],
    ['2026-12-31T23:59:59.123Z', '2026-12-31 23:59:59.123 UTC'],
    ['2026-01-01T00:00:00.000Z', '2026-01-01 00:00:00 UTC'],
    ['-000001-01-01T00:00:00.000Z', '-000001-01-01 00:00:00 UTC'],
  ])('formats %s as absolute UTC', (input, output) => {
    expect(formatUtcTime(input)).toBe(output)
  })

  it.each([
    '',
    'not a date',
    '2026-02-30T00:00:00.000Z',
    '2026-10-01T10:00:00+10:00',
  ])('rejects invalid or non-canonical timestamps: %s', (value) => {
    expect(() => formatUtcTime(value)).toThrow(RangeError)
  })

  it('only includes an album when one exists', () => {
    const track = playingWidget().nowPlaying
    expect(formatTrackMetadata(track)).toBe(
      'Fixture Ensemble - Invented Frequencies',
    )
    expect(formatTrackMetadata({ ...track, album: '' })).toBe(
      'Fixture Ensemble',
    )
    expect(FONT_SIZES).toEqual({
      heading: 18,
      title: 16,
      metadata: 14,
      small: 12,
    })
  })

  function luminance(hex: string): number {
    const channels = [1, 3, 5].map((start) => {
      const channel = Number.parseInt(hex.slice(start, start + 2), 16) / 255
      return channel <= 0.04045
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4
    })
    return (
      (channels[0] ?? 0) * 0.2126 +
      (channels[1] ?? 0) * 0.7152 +
      (channels[2] ?? 0) * 0.0722
    )
  }

  it.each(['dark', 'light'] as const)(
    'keeps all normal %s text above 4.5:1 contrast',
    (theme) => {
      const palette = THEME_PALETTES[theme]
      const background = luminance(palette.background)
      for (const colour of [
        palette.foreground,
        palette.secondary,
        palette.accent,
      ]) {
        const foreground = luminance(colour)
        const ratio =
          (Math.max(foreground, background) + 0.05) /
          (Math.min(foreground, background) + 0.05)
        expect(ratio).toBeGreaterThanOrEqual(4.5)
      }
    },
  )
})
