import { describe, expect, it } from 'vitest'
import {
  parseWidgetOptions,
  WIDGET_THEMES,
  WIDGET_WIDTHS,
} from '../../src/shared/options.js'
import {
  buildEmbedSnippets,
  buildWidgetUrl,
  SNIPPET_TYPES,
} from '../../src/shared/snippets.js'

const origin = 'https://widget.example'
const options = parseWidgetOptions('/?user=Demo_User-1')

describe('stable widget URLs', () => {
  it.each(['svg', 'png', 'embed'] as const)(
    'builds %s with a fixed parameter order',
    (format) => {
      const path = format === 'embed' ? '/embed' : `/widget.${format}`
      const expected = `${origin}${path}?user=Demo_User-1&count=10&theme=dark&width=600`
      expect(buildWidgetUrl(origin, format, options)).toBe(expected)
      expect(buildWidgetUrl(origin, format, options)).toBe(expected)
    },
  )

  it.each([
    'http://evil.example',
    'https://widget.example/path',
    'https://user:pass@widget.example',
    'https://widget.example?host=evil',
    '//widget.example',
    'https://widget.example/',
  ])('rejects a non-canonical public origin: %s', (value) => {
    expect(() => buildWidgetUrl(value, 'png', options)).toThrow()
  })

  it.each(['http://127.0.0.1:3000', 'http://127.0.0.1:3100'])(
    'accepts a designated local origin: %s',
    (value) => {
      expect(buildWidgetUrl(value, 'png', options)).toContain(value)
    },
  )

  it('validates options and the completed URL length', () => {
    expect(() =>
      buildWidgetUrl(origin, 'png', { ...options, user: 'x"><script>' }),
    ).toThrow()
    expect(() =>
      buildWidgetUrl(origin, 'png', { ...options, count: 21 }),
    ).toThrow()
    expect(() =>
      buildWidgetUrl(`https://${'a'.repeat(2048)}.example`, 'png', options),
    ).toThrow()
  })
})

describe('platform snippets', () => {
  for (const theme of WIDGET_THEMES) {
    for (const width of WIDGET_WIDTHS) {
      it.each([1, 10, 20])(
        `builds %i rows at ${width}px in ${theme}`,
        (count) => {
          const output = buildEmbedSnippets(origin, {
            ...options,
            count,
            width,
            theme,
          })
          expect(output.width).toBe(width)
          expect(output.height).toBe(240 + 60 * count)
          expect(output.snippets).toHaveLength(9)
          expect(output.alt).toContain(`${count} completed scrobbles`)
          expect(output.urls.profile).toBe(
            'https://www.last.fm/user/Demo_User-1',
          )
          for (const snippet of output.snippets) {
            if (snippet.id.startsWith('html-')) {
              expect(snippet.code).toContain(
                `width="${width}" height="${240 + 60 * count}"`,
              )
              expect(snippet.code).toContain(
                'loading="lazy" referrerpolicy="no-referrer"',
              )
              expect(snippet.code).toContain('&amp;count=')
            } else {
              expect(snippet.code).toContain('&count=')
              expect(snippet.code).not.toContain('&amp;')
            }
          }
        },
      )
    }
  }

  it('marks verified AniList Markdown PNG as supported while keeping remaining AniList candidates experimental in PNG-first order', () => {
    const output = buildEmbedSnippets(origin, options)
    const anilistImageSnippets = output.snippets.filter(
      (snippet) =>
        snippet.id.startsWith('anilist-') && snippet.id !== 'anilist-link',
    )
    expect(
      anilistImageSnippets.map((snippet) => [snippet.id, snippet.experimental]),
    ).toEqual([
      ['anilist-native-png', true],
      ['anilist-markdown-png', false],
      ['anilist-native-svg', true],
      ['anilist-markdown-svg', true],
    ])
    const candidates = output.snippets.filter((snippet) => snippet.experimental)
    expect(candidates.map((snippet) => snippet.id)).toEqual([
      'anilist-native-png',
      'anilist-native-svg',
      'anilist-markdown-svg',
    ])
    expect(candidates[0]?.code).toBe(
      `[img(${output.urls.png})](${output.urls.profile})`,
    )
    expect(
      output.snippets.find((snippet) => snippet.id === 'anilist-markdown-png')
        ?.code,
    ).toBe(`[![${output.alt}](${output.urls.png})](${output.urls.profile})`)
    expect(
      output.snippets.find((snippet) => snippet.id === 'github-svg')?.code,
    ).toBe(`[![${output.alt}](${output.urls.svg})](${output.urls.profile})`)
    expect(
      output.snippets.find((snippet) => snippet.id === 'html-iframe')?.code,
    ).toContain(`title="${output.alt}"`)
    expect(
      output.snippets.find((snippet) => snippet.id === 'anilist-link')?.code,
    ).toBe(`[View Demo_User-1's Last.fm activity](${output.urls.embed})`)
    expect(SNIPPET_TYPES.every((type) => type.label.length > 0)).toBe(true)
  })
})
