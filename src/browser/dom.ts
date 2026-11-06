export function requireElement<T extends HTMLElement>(
  root: ParentNode,
  selector: string,
): T {
  const element = root.querySelector<T>(selector)
  if (element === null) {
    throw new Error('A required widget element is missing.')
  }
  return element
}

export function onDocumentReady(start: () => void): void {
  if (typeof document === 'undefined') return
  const run = () => {
    try {
      start()
    } catch {
      console.warn('{"event":"WIDGET_INITIALISATION_FAILED"}')
      const status = document.querySelector<HTMLElement>(
        '#widget-status, #form-feedback',
      )
      if (status !== null)
        status.textContent =
          'The widget could not start. Reload the page to try again.'
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run, { once: true })
  } else {
    run()
  }
}
