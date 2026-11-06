import { describe, expect, it } from 'vitest'
import {
  IMAGE_GEOMETRY,
  InvalidRequestError,
  POLLING_POLICY,
  parseRecentOptions,
  parseWidgetOptions,
  WIDGET_DEFAULTS,
  WIDGET_LIMITS,
  WIDGET_THEMES,
  WIDGET_WIDTHS,
} from '../../src/shared/options.js'

describe.each([
  ['widget', parseWidgetOptions],
  ['recent', parseRecentOptions],
] as const)('%s options', (_name, parse) => {
  it('preserves username case and defaults to ten completed tracks', () => {
    expect(parse('/?user=Demo_User-1')).toMatchObject({
      user: 'Demo_User-1',
      count: 10,
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([1, 10, 20])('accepts count %i', (count) => {
    expect(parse(`/?user=demo&count=${count}`).count).toBe(count)
  })

  it('accepts encoded keys/values and unsigned decimal leading zeroes', () => {
    expect(parse('/?u%73er=De%6Do&count=%30%31')).toMatchObject({
      user: 'Demo',
      count: 1,
    })
  })

  it('accepts a 64-character username', () => {
    const user = 'a'.repeat(64)
    expect(parse(`/?user=${user}`).user).toBe(user)
  })

  it.each([
    '/',
    '/?count=10',
    '/?user=',
    '/?user',
    '/?user=demo&user=demo',
    '/?user=demo&u%73er=other',
    '/?user=demo&count=1&count=2',
    '/?user=demo&unknown=1',
    '/?user=demo&__proto__=value',
    '/?user=demo&=value',
    '/?user=demo#fragment',
    '/?user=demo#',
    '/?user=de\nmo',
    '/?user=de\tmo',
    '/?user=demo ',
    '/?user=%20demo',
    '/?user=demo%20',
    '/?user=demo%0A',
    '/?user=de%00mo',
    '/?user=demo%26count%3D1',
    '/?user=demo%3Fcount%3D1',
    '/?user=demo%2Fpath',
    '/?user=demo%23fragment',
    '/?user=demo%40host',
    '/?user=demo.name',
    '/?user=%E6%97%A5%E6%9C%AC',
    '/?user=%',
    '/?user=%FF',
    `/?user=${'a'.repeat(65)}`,
    '/?user=demo&count=',
    '/?user=demo&count=0',
    '/?user=demo&count=21',
    '/?user=demo&count=-1',
    '/?user=demo&count=%2B1',
    '/?user=demo&count=+1',
    '/?user=demo&count=1.0',
    '/?user=demo&count=1.5',
    '/?user=demo&count=1e1',
    '/?user=demo&count=0xA',
    '/?user=demo&count=%201',
    '/?user=demo&count=1%0A',
    '/?user=demo&count=NaN',
    '/?user=demo&count=Infinity',
    '/?user=demo&count=%EF%BC%91',
    `/?user=demo&count=${'9'.repeat(500)}`,
  ])('rejects invalid input %j before outbound work', (url) => {
    expect(() => parse(url)).toThrowError(InvalidRequestError)
    expect(() => parse(url)).toThrowError(
      expect.objectContaining({ code: 'INVALID_REQUEST', status: 400 }),
    )
    expect(fetch).not.toHaveBeenCalled()
  })

  it('checks the original URL length at exactly 2048 and 2049 characters', () => {
    const suffix = '?user=demo'
    const atLimit = `/${'x'.repeat(2048 - suffix.length - 1)}${suffix}`
    expect(atLimit).toHaveLength(WIDGET_LIMITS.maxUrlLength)
    expect(parse(atLimit).user).toBe('demo')
    expect(() => parse(`/${atLimit}`)).toThrowError(
      expect.objectContaining({ code: 'INVALID_REQUEST', status: 414 }),
    )
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not reveal a rejected parameter value in an error', () => {
    const rejected = 'do-not-echo-this-value'
    try {
      parse(`/?user=demo&unknown=${rejected}`)
      expect.unreachable('Unknown options must fail.')
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidRequestError)
      expect(String(error)).not.toContain(rejected)
    }
  })
})

describe('presentation options', () => {
  it('supplies the specified defaults', () => {
    expect(parseWidgetOptions('/widget.svg?user=demo')).toEqual({
      user: 'demo',
      ...WIDGET_DEFAULTS,
    })
  })

  it.each(WIDGET_THEMES)(
    'accepts the %s theme at every supported width',
    (theme) => {
      for (const width of WIDGET_WIDTHS) {
        expect(
          parseWidgetOptions(
            `https://widget.example/widget.png?user=demo&theme=${theme}&width=${width}`,
          ),
        ).toEqual({ user: 'demo', count: 10, theme, width })
      }
    },
  )

  it.each([
    'theme=',
    'theme=Dark',
    'theme=auto',
    'theme=light%0A',
    'theme=light&theme=dark',
    'width=',
    'width=319',
    'width=801',
    'width=0600',
    'width=600.0',
    'width=6e2',
    'width=%2B600',
    'width=600%0A',
    'width=320&width=600',
  ])('rejects invalid presentation options: %s', (query) => {
    expect(() => parseWidgetOptions(`/?user=demo&${query}`)).toThrowError(
      InvalidRequestError,
    )
  })

  it.each(['theme=dark', 'width=600'])(
    'rejects %s on the JSON route',
    (query) => {
      expect(() =>
        parseRecentOptions(`/api/recent?user=demo&${query}`),
      ).toThrowError(InvalidRequestError)
    },
  )

  it('exposes only the two JSON options', () => {
    expect(parseRecentOptions('/api/recent?user=demo')).toEqual({
      user: 'demo',
      count: 10,
    })
  })

  it('keeps fixed geometry and polling contracts browser-safe', () => {
    const baseHeight =
      2 * IMAGE_GEOMETRY.padding +
      IMAGE_GEOMETRY.headerHeight +
      IMAGE_GEOMETRY.currentTrackHeight +
      IMAGE_GEOMETRY.historyHeadingHeight +
      IMAGE_GEOMETRY.footerHeight
    expect(baseHeight).toBe(240)
    expect(baseHeight + IMAGE_GEOMETRY.rowHeight * WIDGET_DEFAULTS.count).toBe(
      840,
    )
    expect(
      (baseHeight + IMAGE_GEOMETRY.rowHeight * 20) * IMAGE_GEOMETRY.pngScale,
    ).toBe(2880)
    expect(WIDGET_LIMITS.maxImageBytes).toBe(2_097_152)
    expect(WIDGET_LIMITS.maxDataBytes).toBe(65_536)
    expect(WIDGET_LIMITS.maxTrackFieldBytes).toBe(4_096)
    expect(POLLING_POLICY).toEqual({
      intervalMs: 30_000,
      requestTimeoutMs: 15_000,
      backoffMs: [30_000, 60_000, 120_000, 300_000],
    })
  })
})
