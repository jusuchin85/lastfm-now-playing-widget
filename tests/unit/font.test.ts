import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { create } from 'fontkit'
import { expect, it } from 'vitest'

function upstreamGitBlob(bytes: Uint8Array): string {
  return createHash('sha1')
    .update(`blob ${bytes.byteLength}\0`)
    .update(bytes)
    .digest('hex')
}

it('vendors the exact upstream font, complete licence and copyright metadata', async () => {
  const [fontBytes, licenceBytes, provenanceBytes] = await Promise.all([
    readFile(
      new URL('../../assets/fonts/NotoSansCJKjp-Regular.otf', import.meta.url),
    ),
    readFile(new URL('../../assets/fonts/OFL.txt', import.meta.url)),
    readFile(
      new URL('../../assets/fonts/provenance.json', import.meta.url),
      'utf8',
    ),
  ])
  expect(fontBytes.byteLength).toBe(16_467_736)
  expect(upstreamGitBlob(fontBytes)).toBe(
    'f56224957fb13a81b4c14bac34f2f058a017f9fb',
  )
  expect(upstreamGitBlob(licenceBytes)).toBe(
    'd952d62c065f3f35fb83a173496e90b21525aef3',
  )
  const provenance: unknown = JSON.parse(provenanceBytes)
  expect(provenance).toMatchObject({
    repository: 'https://github.com/notofonts/noto-cjk',
    commit: 'f8d157532fbfaeda587e826d4cd5b21a49186f7c',
    sourcePath: 'Sans/OTF/Japanese/NotoSansCJKjp-Regular.otf',
    gitObjectFormat: 'sha1',
    gitBlobSha: upstreamGitBlob(fontBytes),
    sizeBytes: fontBytes.byteLength,
    copyright: '\u00a9 2014-2021 Adobe (http://www.adobe.com/).',
    licence: {
      id: 'OFL-1.1',
      sourcePath: 'Sans/LICENSE',
      file: 'OFL.txt',
      gitBlobSha: upstreamGitBlob(licenceBytes),
    },
  })
  const font = create(fontBytes)
  expect(font).toHaveProperty('postscriptName', 'NotoSansCJKjp-Regular')
  expect(font).toHaveProperty(
    'copyright',
    '\u00a9 2014-2021 Adobe (http://www.adobe.com/).',
  )
  expect(fetch).not.toHaveBeenCalled()
})
