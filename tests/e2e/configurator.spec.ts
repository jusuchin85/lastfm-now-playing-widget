import { expect, test } from '@playwright/test'

const origin = 'http://127.0.0.1:3100'

test.describe('web configurator across browsers and viewports', () => {
  let externalRequests: string[] = []
  let dataRequests: string[] = []

  test.beforeEach(async ({ context }) => {
    externalRequests = []
    dataRequests = []
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) {
        externalRequests.push(url.href)
        return route.abort()
      }
      if (
        url.pathname === '/widget.png' ||
        url.pathname === '/widget.svg' ||
        url.pathname === '/api/recent'
      ) {
        dataRequests.push(`${url.pathname}${url.search}`)
      }
      return route.continue()
    })
  })

  test.afterEach(() => {
    expect(externalRequests).toEqual([])
  })

  test('does not query data on initial load, operates by keyboard, and fits the viewport without overflow', async ({
    page,
    viewport,
  }) => {
    const width = viewport?.width ?? 600
    const response = await page.goto(`${origin}/`)
    expect(response?.status()).toBe(200)
    expect(dataRequests).toEqual([])

    await expect(page.locator('#user')).toHaveValue('')
    await expect(page.locator('#count')).toHaveValue('10')
    await expect(page.locator('#theme')).toHaveValue('dark')
    await expect(page.locator('#width')).toHaveValue('600')
    await expect(page.locator('#widget-results')).toBeHidden()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)

    await page.locator('#user').focus()
    await page.keyboard.type('  demo  ')
    await page.locator('#count').fill('1')
    await page.locator('#theme').selectOption('light')
    await page.locator('#width').selectOption(String(width))
    await page.locator('#user').press('Enter')

    await expect(page.locator('#widget-results')).toBeVisible()
    await expect(page.locator('#preview-status')).toHaveText(
      'PNG preview loaded. Profile caches may show an older snapshot.',
    )
    await expect(page.locator('#widget-preview')).toHaveAttribute(
      'src',
      `/widget.png?user=demo&count=1&theme=light&width=${width}`,
    )
    expect(dataRequests).toEqual([
      `/widget.png?user=demo&count=1&theme=light&width=${width}`,
    ])
    expect(
      await page
        .locator('#widget-preview')
        .evaluate((img: HTMLImageElement) => [
          img.naturalWidth,
          img.naturalHeight,
        ]),
    ).toEqual([width * 2, 300 * 2])
    await expect(page.locator('#preview-link')).toHaveAttribute(
      'href',
      'https://www.last.fm/user/demo',
    )
    await expect(page.locator('#standalone-link')).toHaveAttribute(
      'href',
      `${origin}/embed?user=demo&count=1&theme=light&width=${width}`,
    )
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)
  })

  test('generates deterministic public-origin snippets, experimental AniList labels, and handles clipboard success and failure', async ({
    page,
    viewport,
  }) => {
    const width = viewport?.width ?? 600
    await page.goto(`${origin}/`)

    await page.locator('#user').fill('demo')
    await page.locator('#count').fill('10')
    await page.locator('#theme').selectOption('dark')
    await page.locator('#width').selectOption(String(width))
    await page.locator('button[type="submit"]').click()

    await expect(page.locator('#preview-status')).toContainText(
      'PNG preview loaded',
    )

    const expectedQuery = `user=demo&count=10&theme=dark&width=${width}`
    const expectedAlt =
      'Last.fm activity for demo: current track and up to 10 completed scrobbles'
    await expect(page.locator('#snippet-github-svg')).toHaveValue(
      `[![${expectedAlt}](${origin}/widget.svg?${expectedQuery})](https://www.last.fm/user/demo)`,
    )
    await expect(page.locator('#snippet-github-png')).toHaveValue(
      `[![${expectedAlt}](${origin}/widget.png?${expectedQuery})](https://www.last.fm/user/demo)`,
    )
    await expect(page.locator('#snippet-anilist-native-png')).toHaveValue(
      `[img(${origin}/widget.png?${expectedQuery})](https://www.last.fm/user/demo)`,
    )
    await expect(page.locator('#snippet-anilist-link')).toHaveValue(
      `[View demo's Last.fm activity](${origin}/embed?${expectedQuery})`,
    )
    await expect(page.locator('#snippet-html-iframe')).toHaveValue(
      `<iframe src="${origin}/embed?user=demo&amp;count=10&amp;theme=dark&amp;width=${width}" title="${expectedAlt}" width="${width}" height="840" loading="lazy" referrerpolicy="no-referrer"></iframe>`,
    )

    for (const id of [
      'anilist-native-png',
      'anilist-native-svg',
      'anilist-markdown-svg',
    ]) {
      await expect(page.locator(`#${id}-heading`)).toContainText(
        '(experimental)',
      )
    }
    await expect(page.locator('#anilist-markdown-png-heading')).toHaveText(
      'AniList: Markdown PNG image',
    )
    await expect(page.locator('#anilist-link-heading')).toHaveText(
      'AniList: standalone link (not an image)',
    )

    await page.evaluate(() => {
      let copied = ''
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            copied = value
          },
          readText: async () => copied,
        },
      })
    })

    const copyButton = page.locator('button[data-copy="github-svg"]')
    await copyButton.focus()
    await copyButton.press('Enter')
    await expect(page.locator('#copy-feedback')).toHaveText('Snippet copied.')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      await page.locator('#snippet-github-svg').inputValue(),
    )

    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new Error('Synthetic clipboard failure')
          },
        },
      })
    })
    await copyButton.click()
    await expect(page.locator('#copy-feedback')).toHaveText(
      'Could not copy the snippet. Select the text and copy it manually.',
    )
    await expect(page.locator('#snippet-github-svg')).toBeFocused()
  })

  test('rejects invalid form input without issuing outbound preview requests', async ({
    page,
  }) => {
    await page.goto(`${origin}/`)
    await page.locator('#user').fill('demo')
    await page.locator('#count').fill('1')
    await page.locator('button[type="submit"]').click()
    await expect(page.locator('#widget-results')).toBeVisible()
    const requestsBeforeInvalid = dataRequests.length

    await page.locator('#count').fill('0')
    await page.locator('#user').press('Enter')
    await expect(page.locator('#widget-results')).toBeHidden()
    await expect(page.locator('#form-feedback')).toContainText('1 to 20')
    await expect(page.locator('#form-feedback')).toBeFocused()
    expect(dataRequests).toHaveLength(requestsBeforeInvalid)

    await page.locator('#count').fill('10')
    await page.locator('#user').fill('invalid user!')
    await page.locator('#user').press('Enter')
    await expect(page.locator('#widget-results')).toBeHidden()
    await expect(page.locator('#form-feedback')).toContainText(
      'letters, digits',
    )
    expect(dataRequests).toHaveLength(requestsBeforeInvalid)
  })
})
