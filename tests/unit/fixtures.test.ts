import { Socket } from 'node:net'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { Track, WidgetData } from '../../src/shared/model.js'
import { getLastfmFixture, lastfmFixtures } from '../fixtures/lastfm.js'
import { FIXED_TIME } from '../helpers/fake-clock.js'

describe('synthetic Last.fm fixtures', () => {
  it('includes every planned named scenario', () => {
    expect(Object.keys(lastfmFixtures)).toEqual([
      'playing',
      'idle',
      'empty',
      'singleton',
      'duplicatePlays',
      'multipleCurrent',
      'malformed',
      'rateLimited',
      'inaccessible',
      'longText',
      'unicode',
    ])
  })

  it('provides a current track in addition to twenty completed records', () => {
    const tracks = getLastfmFixture('playing').recenttracks.track
    expect(tracks).toHaveLength(21)
    expect(
      tracks.filter((track) => track['@attr']?.nowplaying === 'true'),
    ).toHaveLength(1)
    expect(tracks.filter((track) => track.date !== undefined)).toHaveLength(20)
    expect(tracks[0]?.date).toBeUndefined()
    expect(tracks[1]?.date?.uts).toBe(
      String(Date.parse(FIXED_TIME) / 1000 - 240),
    )
  })

  it('distinguishes completed, empty and singleton shapes', () => {
    const idle = getLastfmFixture('idle').recenttracks.track
    expect(idle).toHaveLength(20)
    expect(idle.every((track) => track.date !== undefined)).toBe(true)
    expect(getLastfmFixture('empty').recenttracks.track).toEqual([])
    expect(
      Array.isArray(getLastfmFixture('singleton').recenttracks.track),
    ).toBe(false)
  })

  it('preserves repeated plays and provides both current-track marker representations', () => {
    const repeated = getLastfmFixture('duplicatePlays').recenttracks.track
    expect(repeated[0]?.name).toBe(repeated[1]?.name)
    expect(repeated[0]?.date.uts).not.toBe(repeated[1]?.date.uts)
    const current = getLastfmFixture('multipleCurrent').recenttracks.track
    expect(current[0]?.['@attr']?.nowplaying).toBe('true')
    expect(current[1]?.['@attr']?.nowplaying).toBe(true)
  })

  it('keeps intentional invalid data, provider errors and typography cases separate', () => {
    expect(getLastfmFixture('malformed').recenttracks.track[0]?.name).toBe(42)
    expect(getLastfmFixture('rateLimited').error).toBe(29)
    expect(getLastfmFixture('inaccessible').error).toBe(999)
    expect(
      getLastfmFixture('longText').recenttracks.track[0]?.name,
    ).toHaveLength(4096)
    expect(getLastfmFixture('unicode').recenttracks.track[0]?.name).toContain(
      'e\u0301',
    )
    expect(getLastfmFixture('unicode').recenttracks.track[0]?.name).toContain(
      '\u{1f989}',
    )
  })

  it("returns fresh copies so one test cannot mutate another test's fixture", () => {
    const copy = getLastfmFixture('playing')
    copy.recenttracks.track.splice(0, copy.recenttracks.track.length)
    expect(getLastfmFixture('playing').recenttracks.track).toHaveLength(21)
    expect(fetch).not.toHaveBeenCalled()
  })
})

it('keeps stale and active track states distinct in the shared type contract', () => {
  expectTypeOf<
    Extract<WidgetData, { state: 'stale' }>['nowPlaying']
  >().toEqualTypeOf<null>()
  expectTypeOf<
    Extract<WidgetData, { state: 'playing' }>['nowPlaying']
  >().toEqualTypeOf<Track>()
  expectTypeOf<WidgetData['state']>().toEqualTypeOf<
    'playing' | 'idle' | 'empty' | 'stale'
  >()
})

it('blocks both fetch and direct sockets in the unit suite', async () => {
  await expect(fetch('https://network.invalid')).rejects.toThrow(
    'Network access is disabled',
  )
  const socket = new Socket()
  try {
    expect(() => socket.connect(443, 'network.invalid')).toThrow(
      'Network access is disabled',
    )
  } finally {
    socket.destroy()
  }
})
