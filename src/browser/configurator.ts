import {
  InvalidRequestError,
  parseWidgetOptions,
  type WidgetOptions,
} from '../shared/options.js'
import { buildEmbedSnippets, type EmbedSnippets } from '../shared/snippets.js'
import { onDocumentReady, requireElement } from './dom.js'

export function parseConfiguration(values: {
  user: string
  count: string
  theme: string
  width: string
}): WidgetOptions {
  const query = new URLSearchParams({ ...values, user: values.user.trim() })
  return parseWidgetOptions(`/?${query}`)
}

export async function copySnippet(
  text: string,
  clipboard: Pick<Clipboard, 'writeText'> | undefined,
): Promise<void> {
  if (clipboard === undefined) {
    throw new Error('Clipboard access is unavailable.')
  }
  await clipboard.writeText(text)
}

export function updatePreview(
  root: HTMLElement,
  snippets: EmbedSnippets,
): void {
  const image = requireElement<HTMLImageElement>(root, 'img#widget-preview')
  const status = requireElement<HTMLParagraphElement>(root, 'p#preview-status')
  const link = requireElement<HTMLAnchorElement>(root, 'a#preview-link')
  const standalone = requireElement<HTMLAnchorElement>(
    root,
    'a#standalone-link',
  )
  image.alt = snippets.alt
  image.width = snippets.width
  image.height = snippets.height
  link.href = snippets.urls.profile
  link.setAttribute(
    'aria-label',
    `${snippets.alt} on Last.fm (opens in a new tab)`,
  )
  standalone.href = snippets.urls.embed
  for (const snippet of snippets.snippets) {
    requireElement<HTMLTextAreaElement>(
      root,
      `textarea#snippet-${snippet.id}`,
    ).value = snippet.code
    requireElement<HTMLButtonElement>(
      root,
      `button[data-copy="${snippet.id}"]`,
    ).disabled = false
  }
  requireElement(root, '#widget-results').hidden = false
  status.textContent = 'Loading the PNG preview.'
  image.onload = () => {
    status.textContent =
      'PNG preview loaded. Profile caches may show an older snapshot.'
  }
  image.onerror = () => {
    status.textContent =
      'The preview could not load. Check the username or try again later.'
  }
  image.hidden = false
  const previewUrl = new URL(snippets.urls.png)
  image.src = `${previewUrl.pathname}${previewUrl.search}`
}

export function startConfigurator(root: HTMLElement): () => void {
  const form = requireElement<HTMLFormElement>(root, 'form#widget-settings')
  const feedback = requireElement<HTMLParagraphElement>(root, 'p#form-feedback')
  const copyFeedback = requireElement<HTMLParagraphElement>(
    root,
    'p#copy-feedback',
  )
  const submit = (event: Event) => {
    event.preventDefault()
    feedback.textContent = ''
    copyFeedback.textContent = ''
    if (root.dataset.serviceEnabled !== 'true') {
      feedback.textContent =
        'The listening service is unavailable. Try again later.'
      return
    }
    try {
      const options = parseConfiguration({
        user: requireElement<HTMLInputElement>(root, 'input#user').value,
        count: requireElement<HTMLInputElement>(root, 'input#count').value,
        theme: requireElement<HTMLSelectElement>(root, 'select#theme').value,
        width: requireElement<HTMLSelectElement>(root, 'select#width').value,
      })
      updatePreview(
        root,
        buildEmbedSnippets(root.dataset.publicOrigin ?? '', options),
      )
    } catch (error) {
      requireElement(root, '#widget-results').hidden = true
      feedback.textContent =
        error instanceof InvalidRequestError
          ? error.message
          : 'Widget generation failed. Reload the page to try again.'
      feedback.focus()
    }
  }
  const copy = async (event: Event) => {
    if (!(event.target instanceof Element)) return
    const button = event.target.closest<HTMLButtonElement>('button[data-copy]')
    if (button === null || button.disabled || !root.contains(button)) return
    const id = button.dataset.copy
    const field = root.querySelector<HTMLTextAreaElement>(
      `textarea#snippet-${id}`,
    )
    if (field === null) return
    try {
      await copySnippet(
        field.value,
        root.ownerDocument.defaultView?.navigator.clipboard,
      )
      copyFeedback.textContent = 'Snippet copied.'
    } catch {
      copyFeedback.textContent =
        'Could not copy the snippet. Select the text and copy it manually.'
      field.focus()
      field.select()
    }
  }
  form.addEventListener('submit', submit)
  root.addEventListener('click', copy)
  return () => {
    form.removeEventListener('submit', submit)
    root.removeEventListener('click', copy)
  }
}

onDocumentReady(() =>
  startConfigurator(requireElement(document, 'main#widget-configurator')),
)
