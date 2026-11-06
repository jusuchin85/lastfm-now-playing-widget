import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { normaliseRecentTracks } from '../../src/lastfm/normalise.js'
import { escapeHtml, renderEmbedPage } from '../../src/render/html.js'
import type { WidgetData } from '../../src/shared/model.js'
import {
  IMAGE_GEOMETRY,
  parseWidgetOptions,
  WIDGET_WIDTHS,
} from '../../src/shared/options.js'
import {
  FONT_SIZES,
  STATE_LABELS,
  THEME_PALETTES,
} from '../../src/shared/presentation.js'
import { getLastfmFixture } from '../fixtures/lastfm.js'
import { FIXED_TIME } from '../helpers/fake-clock.js'
import {
  displayFixture,
  playingWidget,
  RENDER_CASES,
  RENDER_TIME,
} from '../helpers/render-fixture.js'

const options = parseWidgetOptions('/?user=demo')
const dependencies = () => ({ now: RENDER_TIME, report: vi.fn() })

describe('initial HTML presentation', () => {
  it.each(RENDER_CASES)(
    'renders $state with $options',
    ({ state, options: variant }) => {
      const data = displayFixture(state, variant.count)
      const html = renderEmbedPage(data, variant, dependencies())
      expect(html).toContain('<html lang="en-AU"')
      expect(html).toContain(`data-count="${variant.count}"`)
      expect(html).toContain(`data-width="${variant.width}"`)
      expect(html).toContain(`data-theme="${variant.theme}"`)
      expect(html).toContain(`data-state="${state}"`)
      expect(html).toContain(STATE_LABELS[state])
      expect(html).toContain('<ol id="recent-tracks" class="recent-tracks">')
      expect(html.match(/<li class="track">/gu) ?? []).toHaveLength(
        data?.recentTracks.length ?? 0,
      )
      expect(html).toContain('href="https://www.last.fm/user/demo"')
      expect(html).toContain('Data from ')
      expect(html).toContain('href="https://www.last.fm/"')
      expect(html).toContain('<link rel="stylesheet" href="/widget.css">')
      expect(html).toContain(
        '<script type="module" src="/assets/browser/embed.js"></script>',
      )
      if (data !== null) {
        expect(html).toContain(`data-fetched-at="${data.fetchedAt}"`)
        expect(html).toContain(`data-fresh-until="${data.freshUntil}"`)
        expect(html).toContain(`data-expires-at="${data.expiresAt}"`)
        expect(html).toContain(
          `<time datetime="${FIXED_TIME}">2026-10-01 00:00:00 UTC</time>`,
        )
        for (const track of data.recentTracks) {
          expect(html).toContain(`datetime="${track.playedAt}"`)
          expect(html).toContain(escapeHtml(track.title))
        }
      } else {
        expect(html).not.toContain('data-fetched-at')
        expect(html).not.toContain('<time')
        expect(html).toContain('No successful check available')
      }
    },
  )

  it('has a small, separate live status region and a semantic heading hierarchy', () => {
    const html = renderEmbedPage(playingWidget(), options, dependencies())
    expect(html.match(/aria-live=/gu)).toHaveLength(1)
    expect(html).toContain(
      '<p id="widget-status" role="status" aria-live="polite" aria-atomic="true">Now playing</p>',
    )
    expect(html).toContain(
      '<main id="lastfm-widget" class="widget" aria-labelledby="account-heading"',
    )
    expect(html).toContain('<h1 id="account-heading">')
    expect(html).toContain(
      '<section class="current-status" aria-labelledby="current-heading">',
    )
    expect(html).toContain('<h2 id="current-heading">Now playing</h2>')
    expect(html).toContain(
      '<section class="recent-history" aria-labelledby="history-heading">',
    )
    expect(html).toContain('<h2 id="history-heading">Recent tracks</h2>')
    const history = html.match(/<ol\b[^>]*>([\s\S]*?)<\/ol>/u)?.[1]
    expect(history).not.toContain('aria-live')
    expect(history).not.toContain('Synthetic Current Signal')
  })

  it('clears active status and expired history without renewing observation timestamps', () => {
    const data = playingWidget()
    const stale = renderEmbedPage(data, options, {
      ...dependencies(),
      now: Date.parse(data.freshUntil),
    })
    expect(stale).toContain('<h2 id="current-heading">Last seen playing</h2>')
    expect(stale).not.toContain('Now playing')
    const expired = renderEmbedPage(data, options, {
      ...dependencies(),
      now: Date.parse(data.expiresAt),
    })
    expect(expired).toContain('Saved listening data has expired.')
    expect(expired).toContain(
      '<ol id="recent-tracks" class="recent-tracks"></ol>',
    )
    expect(expired).not.toContain('Synthetic')
    expect(expired).toContain(`data-fetched-at="${FIXED_TIME}"`)
    expect(data.state).toBe('playing')
  })

  it.each(['singleton', 'duplicatePlays', 'longText', 'unicode'] as const)(
    'keeps complete real text and list rows for the %s fixture',
    (fixture) => {
      const snapshot = normaliseRecentTracks(
        getLastfmFixture(fixture),
        'demo',
        RENDER_TIME,
      )
      const data: WidgetData = {
        ...playingWidget(),
        state: 'idle',
        nowPlaying: null,
        recentTracks: snapshot.recentTracks,
      }
      const html = renderEmbedPage(data, options, dependencies())
      expect(html.match(/<li class="track">/gu)).toHaveLength(
        snapshot.recentTracks.length,
      )
      for (const track of snapshot.recentTracks) {
        expect(html).toContain(escapeHtml(track.title))
        expect(html).toContain(escapeHtml(track.artist))
      }
      expect(html).not.toContain('<svg')
    },
  )

  it('does not add fake tracks to empty or unavailable history', () => {
    for (const state of ['empty', 'unavailable'] as const) {
      const html = renderEmbedPage(
        displayFixture(state),
        options,
        dependencies(),
      )
      expect(html).toContain('id="history-empty"')
      expect(html).toContain('data-count="10"')
      expect(html).not.toMatch(/<li\b/u)
      expect(html).not.toContain('Synthetic Signal')
    }
  })

  it('escapes text and quoted attributes independently of XML conventions', () => {
    const malicious = `&"'><script>alert(1)</script><img src=x onerror="bad">`
    const data = playingWidget()
    const html = renderEmbedPage(
      {
        ...data,
        nowPlaying: {
          ...data.nowPlaying,
          title: malicious,
          artist: malicious,
          album: malicious,
        },
      },
      options,
      dependencies(),
    )
    expect(html).toContain(`<bdi>${escapeHtml(malicious)}</bdi>`)
    expect(html).toContain(
      `aria-label="${escapeHtml(`${malicious} (opens in a new tab)`)}"`,
    )
    expect(html).not.toContain('<img')
    expect(html).not.toMatch(/\son[a-z]+="/iu)
    expect(html.match(/<script\b/gu)).toHaveLength(1)
    expect(escapeHtml('&<>"\'\r\n\t')).toBe(
      '&amp;&lt;&gt;&quot;&#39;&#13;&#10;&#9;',
    )
  })

  it.each([
    'http://www.last.fm/music/fixture',
    'javascript:alert(1)',
    '//www.last.fm/music/fixture',
    'https://www.last.fm.evil.example/music/fixture',
    'https://www.last.fm:444/music/fixture',
    'https://user:password@www.last.fm/music/fixture',
    'https://www.last.fm\\@evil.example/music/fixture',
  ])(
    'omits an unsafe track link with a metadata-free diagnostic: %s',
    (url) => {
      const data = playingWidget()
      const report = vi.fn()
      const html = renderEmbedPage(
        { ...data, nowPlaying: { ...data.nowPlaying, url } },
        options,
        {
          now: RENDER_TIME,
          report,
        },
      )
      expect(html).not.toContain(`href="${escapeHtml(url)}"`)
      expect(html).toContain(
        `<p class="track-title"><bdi>${data.nowPlaying.title}</bdi></p>`,
      )
      expect(report.mock.calls).toEqual([[{ event: 'RENDER_LINK_OMITTED' }]])
    },
  )

  it('accepts validated Last.fm links, escapes URL ampersands and handles missing albums/links', () => {
    const data = playingWidget()
    const html = renderEmbedPage(
      {
        ...data,
        nowPlaying: {
          ...data.nowPlaying,
          album: '',
          url: 'https://last.fm:443/music/Fixture?a=1&b=2',
        },
      },
      options,
      dependencies(),
    )
    expect(html).toContain('href="https://last.fm/music/Fixture?a=1&amp;b=2"')
    expect(html).toContain(
      '<p class="track-metadata"><bdi>Fixture Ensemble</bdi></p>',
    )
    expect(html).toContain('target="_blank" rel="noopener noreferrer"')
    const report = vi.fn()
    renderEmbedPage(
      { ...data, nowPlaying: { ...data.nowPlaying, url: null } },
      options,
      {
        now: RENDER_TIME,
        report,
      },
    )
    expect(report).not.toHaveBeenCalled()

    const artworkDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const withCover = renderEmbedPage(
      { ...data, nowPlaying: { ...data.nowPlaying, artworkDataUrl } },
      options,
      dependencies(),
    )
    expect(withCover).toContain('<div id="current-track" class="has-cover">')
    expect(withCover).toContain(
      `<img id="current-cover" class="current-cover" src="${artworkDataUrl}" alt="" width="40" height="40">`,
    )
  })

  it('derives the requested profile URL and never serialises incidental credentials', () => {
    const data = {
      ...playingWidget(),
      profileUrl: 'javascript:alert(1)',
      apiKey: 'synthetic-private-key',
    }
    const html = renderEmbedPage(data, options, dependencies())
    expect(html).toContain('href="https://www.last.fm/user/demo"')
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('synthetic-private-key')
  })

  it('fails explicitly and safely on unrepresentable text or mismatched input', () => {
    const data = playingWidget()
    const report = vi.fn()
    expect(() =>
      renderEmbedPage(
        { ...data, nowPlaying: { ...data.nowPlaying, title: '\u0000private' } },
        options,
        { now: RENDER_TIME, report },
      ),
    ).toThrowError(
      expect.objectContaining({ code: 'INTERNAL_ERROR', status: 500 }),
    )
    expect(report.mock.calls).toEqual([[{ event: 'RENDER_FAILED' }]])
    expect(() =>
      renderEmbedPage(data, { ...options, user: 'other' }, dependencies()),
    ).toThrow()
  })
})

describe('HTML style contracts', () => {
  const css = readFileSync(
    new URL('../../public/widget.css', import.meta.url),
    'utf8',
  )

  it.each(['dark', 'light'] as const)(
    'matches the shared %s palette',
    (theme) => {
      const block = css.match(
        new RegExp(`\\[data-theme=['"]${theme}['"]\\]\\s*\\{([^}]+)\\}`, 'u'),
      )?.[1]
      expect(block).toBeDefined()
      for (const [name, value] of Object.entries(THEME_PALETTES[theme])) {
        expect(block).toContain(`--${name}: ${value};`)
      }
    },
  )

  it('matches shared geometry and font sizes without inline styles', () => {
    const geometry = {
      padding: IMAGE_GEOMETRY.padding,
      'header-height': IMAGE_GEOMETRY.headerHeight,
      'current-track-height': IMAGE_GEOMETRY.currentTrackHeight,
      'history-heading-height': IMAGE_GEOMETRY.historyHeadingHeight,
      'row-height': IMAGE_GEOMETRY.rowHeight,
      'footer-height': IMAGE_GEOMETRY.footerHeight,
    }
    for (const [name, value] of Object.entries(geometry)) {
      expect(css).toContain(`--${name}: ${value}px;`)
    }
    for (const [name, value] of Object.entries(FONT_SIZES)) {
      expect(css).toContain(`--font-${name}: ${value}px;`)
    }
    expect(
      renderEmbedPage(playingWidget(), options, dependencies()),
    ).not.toMatch(/<style\b|\sstyle="/u)
  })

  it('reserves every allowed history capacity and caps width to the containing viewport', () => {
    for (let count = 1; count <= 20; count++) {
      expect(css).toMatch(
        new RegExp(
          `\\[data-count=['"]${count}['"]\\]\\s*\\{\\s*--history-count: ${count};`,
          'u',
        ),
      )
    }
    for (const width of WIDGET_WIDTHS) {
      expect(css).toMatch(
        new RegExp(
          `\\[data-width=['"]${width}['"]\\]\\s*\\{\\s*--widget-width: ${width}px;`,
          'u',
        ),
      )
    }
    expect(css).toContain(
      'min-block-size: calc(var(--history-count) * var(--row-height))',
    )
    expect(css).toContain('block-size: var(--current-track-height)')
    expect(css).toContain('padding: calc(var(--padding) - 1px)')
    expect(css).toContain('block-size: var(--footer-height)')
    expect(css).toContain('padding-block-start: 3px')
    expect(css).toContain('line-height: 15px')
    expect(css).toContain('inline-size: 100%')
    expect(css).toContain('max-inline-size: var(--widget-width)')
    expect(css).toContain('box-sizing: border-box')
    expect(css).toContain('text-overflow: ellipsis')
  })

  it('uses system fonts, visible keyboard focus and no animation or external requests', () => {
    expect(css).toMatch(/font-family:\s*system-ui/u)
    expect(css).toContain('a:focus-visible')
    expect(css).toContain('outline: 2px solid var(--accent)')
    expect(css).not.toMatch(
      /@import|@font-face|url\s*\(|(?:animation|transition)[\w-]*\s*:/iu,
    )
  })
})
