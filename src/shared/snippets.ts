import { lastfmProfileUrl } from './links.js'
import { escapeHtml } from './markup.js'
import {
  InvalidRequestError,
  parseWidgetOptions,
  WIDGET_LIMITS,
  type WidgetOptions,
} from './options.js'
import { getCardDimensions } from './presentation.js'

export const SNIPPET_TYPES = [
  { id: 'github-svg', label: 'GitHub: SVG image', experimental: false },
  { id: 'github-png', label: 'GitHub: PNG alternative', experimental: false },
  {
    id: 'anilist-native-png',
    label: 'AniList: native PNG image',
    experimental: true,
  },
  {
    id: 'anilist-markdown-png',
    label: 'AniList: Markdown PNG image',
    experimental: false,
  },
  {
    id: 'anilist-native-svg',
    label: 'AniList: native SVG image',
    experimental: true,
  },
  {
    id: 'anilist-markdown-svg',
    label: 'AniList: Markdown SVG image',
    experimental: true,
  },
  {
    id: 'anilist-link',
    label: 'AniList: standalone link (not an image)',
    experimental: false,
  },
  { id: 'html-image', label: 'Website: linked PNG image', experimental: false },
  {
    id: 'html-iframe',
    label: 'Website: live HTML iframe',
    experimental: false,
  },
] as const

export interface EmbedSnippet {
  readonly id: (typeof SNIPPET_TYPES)[number]['id']
  readonly label: string
  readonly experimental: boolean
  readonly code: string
}

export interface EmbedSnippets {
  readonly urls: {
    readonly svg: string
    readonly png: string
    readonly embed: string
    readonly profile: string
  }
  readonly width: number
  readonly height: number
  readonly alt: string
  readonly snippets: readonly EmbedSnippet[]
}

export function buildWidgetUrl(
  publicOrigin: string,
  format: 'svg' | 'png' | 'embed',
  options: WidgetOptions,
): string {
  const origin = new URL(publicOrigin)
  if (
    origin.origin !== publicOrigin ||
    !(
      origin.protocol === 'https:' ||
      ['http://127.0.0.1:3000', 'http://127.0.0.1:3100'].includes(publicOrigin)
    )
  ) {
    throw new RangeError('A validated public origin is required.')
  }
  const query = new URLSearchParams({
    user: options.user,
    count: String(options.count),
    theme: options.theme,
    width: String(options.width),
  })
  parseWidgetOptions(`/?${query}`)
  const url = new URL(
    format === 'embed' ? '/embed' : `/widget.${format}`,
    origin,
  )
  url.search = query.toString()
  if (url.href.length > WIDGET_LIMITS.maxUrlLength) {
    throw new InvalidRequestError(
      'The request URL exceeds 2048 characters.',
      414,
    )
  }
  return url.href
}

export function buildEmbedSnippets(
  publicOrigin: string,
  options: WidgetOptions,
): EmbedSnippets {
  const urls = {
    svg: buildWidgetUrl(publicOrigin, 'svg', options),
    png: buildWidgetUrl(publicOrigin, 'png', options),
    embed: buildWidgetUrl(publicOrigin, 'embed', options),
    profile: lastfmProfileUrl(options.user),
  }
  const { width, height } = getCardDimensions(options.count, options.width)
  const alt = `Last.fm activity for ${options.user}: current track and up to ${options.count} completed scrobbles`
  const markdown = (url: string) => `[![${alt}](${url})](${urls.profile})`
  const codes: Record<EmbedSnippet['id'], string> = {
    'github-svg': markdown(urls.svg),
    'github-png': markdown(urls.png),
    'anilist-native-png': `[img(${urls.png})](${urls.profile})`,
    'anilist-markdown-png': markdown(urls.png),
    'anilist-native-svg': `[img(${urls.svg})](${urls.profile})`,
    'anilist-markdown-svg': markdown(urls.svg),
    'anilist-link': `[View ${options.user}'s Last.fm activity](${urls.embed})`,
    'html-image': `<a href="${escapeHtml(urls.profile)}" rel="noopener noreferrer" target="_blank"><img src="${escapeHtml(urls.png)}" alt="${escapeHtml(alt)}" width="${width}" height="${height}" loading="lazy" referrerpolicy="no-referrer"></a>`,
    'html-iframe': `<iframe src="${escapeHtml(urls.embed)}" title="${escapeHtml(alt)}" width="${width}" height="${height}" loading="lazy" referrerpolicy="no-referrer"></iframe>`,
  }
  return {
    urls,
    width,
    height,
    alt,
    snippets: SNIPPET_TYPES.map((type) => ({ ...type, code: codes[type.id] })),
  }
}
