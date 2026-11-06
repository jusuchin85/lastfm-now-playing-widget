import { FIXED_TIME } from '../helpers/fake-clock.js'

interface RawTrack {
  name: string
  artist: { '#text': string }
  album?: { '#text': string }
  url?: string
  date?: { uts: string; '#text': string }
  '@attr'?: { nowplaying: 'true' | true }
}

const fixedSeconds = Date.parse(FIXED_TIME) / 1000

function completedTrack(index: number) {
  const seconds = fixedSeconds - (index + 1) * 240
  return {
    name: `Synthetic Signal ${index + 1}`,
    artist: { '#text': 'Fixture Ensemble' },
    album: { '#text': 'Invented Frequencies' },
    url: `https://www.last.fm/music/Fixture+Ensemble/_/Synthetic+Signal+${index + 1}`,
    date: {
      uts: String(seconds),
      '#text': new Date(seconds * 1000).toISOString(),
    },
  }
}

function completedTracks(): RawTrack[] {
  return Array.from({ length: 20 }, (_, index) => completedTrack(index))
}

function currentTrack(): RawTrack {
  return {
    name: 'Synthetic Current Signal',
    artist: { '#text': 'Fixture Ensemble' },
    album: { '#text': 'Invented Frequencies' },
    url: 'https://www.last.fm/music/Fixture+Ensemble/_/Synthetic+Current+Signal',
    '@attr': { nowplaying: 'true' },
  }
}

function response<T extends RawTrack | RawTrack[]>(track: T) {
  return { recenttracks: { track, '@attr': { user: 'demo' } } }
}

export const playing = response([currentTrack(), ...completedTracks()])
export const idle = response(completedTracks())
export const empty = response([])
export const singleton = response(completedTrack(0))
export const duplicatePlays = response([
  completedTrack(0),
  { ...completedTrack(0), date: completedTrack(1).date },
])
export const multipleCurrent = response([
  currentTrack(),
  {
    ...currentTrack(),
    name: 'Another Synthetic Current Signal',
    '@attr': { nowplaying: true },
  },
  ...completedTracks(),
])
export const malformed = {
  recenttracks: {
    track: [
      {
        name: 42,
        artist: { '#text': 'Fixture Ensemble' },
        date: { uts: 'not-a-timestamp' },
      },
    ],
  },
}
export const rateLimited = {
  error: 29,
  message: 'Synthetic rate-limit response.',
}
// This intentionally unrecognised code is not a claim about private-account errors.
export const inaccessible = {
  error: 999,
  message: 'Synthetic inaccessible-account response.',
}
export const longText = response([
  { ...completedTrack(0), name: 'x'.repeat(4096) },
])
export const unicode = response([
  {
    ...completedTrack(0),
    name: 'Signal & "echo" <test> \u65e5\u672c\u8a9e e\u0301 \u{1f989}',
    artist: { '#text': 'Synthetic Caf\u00e9' },
  },
])

export const lastfmFixtures = {
  playing,
  idle,
  empty,
  singleton,
  duplicatePlays,
  multipleCurrent,
  malformed,
  rateLimited,
  inaccessible,
  longText,
  unicode,
}

export function getLastfmFixture<Name extends keyof typeof lastfmFixtures>(
  name: Name,
): (typeof lastfmFixtures)[Name] {
  return structuredClone(lastfmFixtures[name])
}
