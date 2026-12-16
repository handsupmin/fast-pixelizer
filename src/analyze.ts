import type { ImageLike } from './index'
import {
  LineCanvas,
  OUTLINE_STYLE_COVERAGE,
  RING,
  cornerPixels,
  findExtraLayers,
  findSpurs,
  measureCorners,
  measureThickness,
} from './lines'
import type { CornerStyle } from './lines'

export interface PixelArtReport {
  /** 0–100. Higher is cleaner pixel art. */
  score: number
  width: number
  height: number
  /** Distinct opaque colors. */
  colors: number
  opaquePixels: number
  /** Opaque pixels with no same-colored neighbor (noise, or deliberate 1-px details). */
  orphanPixels: number
  /** Whether the art has transparent pixels (a sprite rather than a full scene). */
  hasTransparency: boolean
  /** Share of silhouette pixels that are line ink. `null` when there is no silhouette or no ink. */
  outlineCoverage: number | null
  /** Outline thickness the art is drawn with, in pixels. `null` when it has no outline. */
  lineThickness: number | null
  /** Share of the outline that is exactly `lineThickness` thick. `null` without an outline. */
  evenLines: number | null
  /** Ink pixels in stubs that stick out of the outline. */
  strayInk: number
  /** How the outline turns corners. `null` without an outline. */
  cornerStyle: CornerStyle | null
  /** Outline steps that do not follow `cornerStyle`. */
  mixedCorners: number
  /** Ink lightness threshold used for the line measurements. */
  inkThreshold: number | null
}

/**
 * Measures how clean a grid-level pixel art image is (one image pixel per art pixel).
 * Use it to compare candidates, or to show users what `cleanSprite()` would fix.
 */
export function analyzePixelArt(input: ImageLike): PixelArtReport {
  const c = new LineCanvas(input)
  c.inkThreshold = c.detectInk()
  const { width, height, total } = c

  const colors = new Set<number>()
  let opaquePixels = 0
  let orphanPixels = 0
  let hasTransparency = false
  for (let i = 0; i < total; i++) {
    if (!c.opaque(i)) {
      hasTransparency = true
      continue
    }
    opaquePixels++
    const own = c.key(i)
    colors.add(own)
    const x = i % width
    const y = (i - x) / width
    let same = false
    for (const [dx, dy] of RING) {
      const n = c.at(x + dx, y + dy)
      if (n >= 0 && c.opaque(n) && c.key(n) === own) {
        same = true
        break
      }
    }
    if (!same) orphanPixels++
  }

  let outlineCoverage: number | null = null
  let lineThickness: number | null = null
  let evenLines: number | null = null
  let cornerStyle: CornerStyle | null = null
  let strayInk = 0
  let mixedCorners = 0
  let outlinePixels = 0
  if (c.inkThreshold !== null && hasTransparency) {
    outlineCoverage = c.outlineCoverage()
    if (outlineCoverage !== null && outlineCoverage >= OUTLINE_STYLE_COVERAGE) {
      lineThickness = measureThickness(c) ?? 1
      cornerStyle = measureCorners(c, lineThickness) ?? 'square'
      const depth = c.depth(4)
      let thinSpots = 0
      for (let i = 0; i < total; i++) {
        if (!c.opaque(i) || depth[i] > lineThickness) continue
        if (c.ink(i)) outlinePixels++
        else if (depth[i] > 1) thinSpots++
      }
      const extra = findExtraLayers(c, lineThickness, cornerStyle).length
      if (outlinePixels) evenLines = Math.max(0, 1 - (extra + thinSpots) / outlinePixels)
      for (const group of findSpurs(c, lineThickness)) strayInk += group.length
      const corners = cornerPixels(c, lineThickness)
      const inked = corners.filter((i) => c.ink(i)).length
      mixedCorners = cornerStyle === 'square' ? corners.length - inked : inked
    }
  }

  const orphanRate = opaquePixels ? orphanPixels / opaquePixels : 0
  let score = 100 - Math.min(35, orphanRate * 250)
  if (outlineCoverage !== null && outlineCoverage >= OUTLINE_STYLE_COVERAGE) {
    score -= (1 - outlineCoverage) * 30
  }
  if (evenLines !== null) score -= (1 - evenLines) * 40
  if (outlinePixels) {
    score -= Math.min(10, (strayInk / outlinePixels) * 150)
    score -= Math.min(10, (mixedCorners / outlinePixels) * 60)
  }

  return {
    score: Math.max(0, Math.min(100, Math.round(score * 10) / 10)),
    width,
    height,
    colors: colors.size,
    opaquePixels,
    orphanPixels,
    hasTransparency,
    outlineCoverage,
    lineThickness,
    evenLines,
    strayInk,
    cornerStyle,
    mixedCorners,
    inkThreshold: c.inkThreshold,
  }
}
