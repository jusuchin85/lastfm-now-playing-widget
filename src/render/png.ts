import type { Buffer } from 'node:buffer'
import { Resvg } from '@resvg/resvg-js'
import type { WidgetData } from '../shared/model.js'
import { IMAGE_GEOMETRY, type WidgetOptions } from '../shared/options.js'
import { getCardDimensions } from '../shared/presentation.js'
import {
  assertImageSize,
  type RenderDependencies,
  renderOperation,
} from './common.js'
import { renderSvg } from './svg.js'

export function renderPng(
  data: WidgetData | null,
  options: WidgetOptions,
  dependencies: RenderDependencies = {},
): Buffer {
  const svg = renderSvg(data, options, dependencies)
  return renderOperation(() => {
    const dimensions = getCardDimensions(options.count, options.width)
    const renderer = new Resvg(svg, {
      fitTo: { mode: 'zoom', value: IMAGE_GEOMETRY.pngScale },
      font: { loadSystemFonts: false, fontFiles: [], fontDirs: [] },
      logLevel: 'off',
    })
    if (renderer.imagesToResolve().length !== 0) {
      throw new Error('Widget images must not reference external resources.')
    }
    const image = renderer.render()
    if (
      image.width !== dimensions.pixelWidth ||
      image.height !== dimensions.pixelHeight
    ) {
      throw new Error('The rasterised widget has unexpected dimensions.')
    }
    const bytes = image.asPng()
    assertImageSize(bytes)
    return bytes
  }, dependencies.report)
}
