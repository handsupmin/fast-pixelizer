import { clearBackgroundPockets, removeBackground } from './background'
import { labDistance, rgbToOklab } from './color'
import { measureSource } from './guide'
import type { SourceEvidence, SourceGuide } from './guide'
import type { ImageLike } from './index'
import {
  EVIDENCE_INK_SHARE,
  EVIDENCE_SOLID_INK,
  LineCanvas,
  OUTLINE_STYLE_COVERAGE,
  fillPalette,
  nearbyInk,
  nearestColor,
  refineCanvas,
} from './lines'
import type { RefineLinesOptions, RefineLinesStats } from './lines'

export interface CleanSpriteOptions extends RefineLinesOptions {
  /**
   * The image the grid was sampled from, with the cuts `snap()` reports for it
   * (`sourceColCuts` / `sourceRowCuts`).
   * With it, the outline follows what the source really draws instead of a per-cell vote:
   * lines that straddle two cells are recovered, and background that shows through is cut.
   */
  source?: SourceGuide
  /**
   * Backdrop handling when the image has no transparency yet: `'auto'` detects a flat
   * backdrop and cuts it, a color cuts that color, `false` leaves it. @default 'auto'
   */
  background?: 'auto' | [number, number, number] | false
  /** OKLab distance (0–1) that still counts as backdrop. Detected when omitted. */
  tolerance?: number
}

export interface CleanSpriteStats extends RefineLinesStats {
  /** Backdrop pixels that were cut. */
  backgroundRemoved: number
  /** Cells whose content was corrected from the source (outline recovered, residue cut). */
  cellsCorrected: number
}

export interface CleanSpriteResult {
  data: Uint8ClampedArray
  width: number
  height: number
  /** Backdrop color that was cut, or `null`. Pass it back in to treat more frames the same way. */
  background: [number, number, number] | null
  tolerance: number
  stats: CleanSpriteStats
}

const OPAQUE = 128
const BORDER_DOMINANCE = 0.6
const SOURCE_BACKDROP_TOLERANCE = 0.06
/** Share of exact-backdrop pixels a walled-in region needs to count as a gap. */
const POCKET_BACKDROP_MATCH = 0.25
/** A highlight counts as visible when one of its cells is at most this much darker than it. */
const HIGHLIGHT_VISIBLE_MARGIN = 0.12
/** A recovered highlight uses a palette color when one is this close. */
const HIGHLIGHT_PALETTE_DISTANCE = 0.08
/** Least ink a mostly-backdrop cell must hold to carry part of a split line. */
const THIN_SLICE_INK = 0.2
/** Ink the two halves of a split line must add up to. */
const SPLIT_LINE_INK = 0.5
const SPLIT_LINE_MARGIN = 0.15

/** The flat color around a source image, when its border is mostly one color. */
function detectSourceBackdrop(source: ImageLike): [number, number, number] | null {
  const { data, width, height } = source
  const buckets = new Map<number, [number, number, number, number]>()
  let samples = 0
  const sample = (i: number) => {
    const o = i * 4
    if (data[o + 3] < OPAQUE) return
    samples++
    const bucket = ((data[o] >> 4) << 8) | ((data[o + 1] >> 4) << 4) | (data[o + 2] >> 4)
    const entry = buckets.get(bucket)
    if (entry) {
      entry[0] += data[o]
      entry[1] += data[o + 1]
      entry[2] += data[o + 2]
      entry[3]++
    } else {
      buckets.set(bucket, [data[o], data[o + 1], data[o + 2], 1])
    }
  }
  for (let x = 0; x < width; x++) {
    sample(x)
    sample((height - 1) * width + x)
  }
  for (let y = 1; y < height - 1; y++) {
    sample(y * width)
    sample(y * width + width - 1)
  }
  let best: [number, number, number, number] | null = null
  for (const entry of buckets.values()) if (!best || entry[3] > best[3]) best = entry
  if (!best || best[3] < samples * BORDER_DOMINANCE) return null
  return [
    Math.round(best[0] / best[3]),
    Math.round(best[1] / best[3]),
    Math.round(best[2] / best[3]),
  ]
}

function sourceHasTransparency(source: ImageLike) {
  for (let o = 3; o < source.data.length; o += 4) if (source.data[o] < OPAQUE) return true
  return false
}

/**
 * Redraws which cells belong to the sprite from the source instead of a majority vote.
 * A line that straddles two cells loses the vote in both; here the outer cell keeps it,
 * so the outline survives and the fill inside it is not eaten.
 */
function rebuildSilhouette(
  canvas: LineCanvas,
  evidence: SourceEvidence,
  backdrop: { color: [number, number, number]; tolerance: number } | null,
  restoreInterior: boolean,
): number {
  const { width, total } = canvas
  // The source knows the art is outlined even where the grid lost the line.
  const outlined =
    evidence.thickness !== null || (canvas.outlineCoverage() ?? 0) >= OUTLINE_STYLE_COVERAGE
  const inkColor = canvas.dominantInk()
  const palette = fillPalette(canvas)
  const backdropLab = backdrop ? rgbToOklab(...backdrop.color) : null
  const isBackdropColor = (i: number) =>
    backdropLab !== null &&
    labDistance(canvas.lab(canvas.key(i)), backdropLab) <= backdrop!.tolerance

  const KEEP = 1
  const LINE_SLICE = 2
  const keep = new Uint8Array(total)
  // Slices that lean on a cell already holding the line in full: [cell, across-is-horizontal].
  const leaning: [number, boolean][] = []
  for (let i = 0; i < total; i++) {
    const s = evidence.subject[i]
    const k = evidence.ink[i]
    if (s >= 0.5) {
      keep[i] = KEEP
    } else if (outlined && k >= THIN_SLICE_INK && k >= evidence.fill[i]) {
      // Mostly backdrop, but it carries a slice of the outline. It keeps the line unless the
      // cell that slice leans on already holds the line in full.
      const dx = evidence.inkOffsetX[i]
      const dy = evidence.inkOffsetY[i]
      const x = i % width
      const y = (i - x) / width
      const horizontal = Math.abs(dx) >= Math.abs(dy)
      const partner = horizontal ? canvas.at(x + Math.sign(dx), y) : canvas.at(x, y + Math.sign(dy))
      const partnerInk = partner >= 0 && partner !== i ? evidence.ink[partner] : 0
      if (s < EVIDENCE_INK_SHARE) {
        // A line thinner than a cell, split between this cell and the one it leans on:
        // neither holds enough on its own, together they do. The bigger half keeps it.
        const split =
          k + partnerInk >= SPLIT_LINE_INK &&
          partnerInk < EVIDENCE_SOLID_INK &&
          k >= partnerInk - SPLIT_LINE_MARGIN
        if (split) keep[i] = LINE_SLICE
      } else if (partnerInk >= EVIDENCE_SOLID_INK) {
        leaning.push([i, horizontal])
      } else {
        keep[i] = LINE_SLICE
      }
    }
  }
  // Where the line turns a corner, the slice leans on the other arm of the corner. It still
  // belongs to the line when the slice next to it along the line was kept.
  const continued = leaning.filter(([i, horizontal]) => {
    const x = i % width
    const y = (i - x) / width
    const along = horizontal
      ? [canvas.at(x, y - 1), canvas.at(x, y + 1)]
      : [canvas.at(x - 1, y), canvas.at(x + 1, y)]
    return along.some((n) => n >= 0 && keep[n] === LINE_SLICE)
  })
  for (const [i] of continued) keep[i] = KEEP

  let corrected = 0
  const restore: [number, number][] = []
  for (let i = 0; i < total; i++) {
    const s = evidence.subject[i]
    if (canvas.opaque(i)) {
      // Clearly backdrop, or a backdrop-colored cell the flood could not reach.
      if (!keep[i] && (s < EVIDENCE_INK_SHARE || isBackdropColor(i))) {
        canvas.erase(i)
        corrected++
      }
      continue
    }
    if (!keep[i]) continue
    // An already-cut sprite may have openings the source cannot know about.
    if (!restoreInterior && s >= 0.999) continue
    const k = evidence.ink[i]
    let color: number | null = null
    if (inkColor !== null && k >= Math.max(EVIDENCE_INK_SHARE, evidence.fill[i])) {
      color = nearbyInk(canvas, i, inkColor)
    } else {
      const sourceColor = evidence.fillColor(i)
      if (sourceColor !== null) color = nearestColor(canvas, palette, sourceColor)
    }
    if (color !== null) restore.push([i, color])
  }
  for (const [i, color] of restore) canvas.setKey(i, color)

  // A bright spot the grid lost entirely (an eye shine split between two cells) goes back
  // into the cell that holds most of it.
  let recovered = 0
  for (const spot of evidence.highlights) {
    if (!canvas.opaque(spot.cell)) continue
    const spotLightness = canvas.lab(spot.color)[0]
    const shown = spot.cells.some(
      (i) => canvas.opaque(i) && canvas.lightness(i) >= spotLightness - HIGHLIGHT_VISIBLE_MARGIN,
    )
    if (shown) continue
    const nearest = nearestColor(canvas, palette, spot.color)
    const close =
      nearest !== null &&
      labDistance(canvas.lab(nearest), canvas.lab(spot.color)) <= HIGHLIGHT_PALETTE_DISTANCE
    canvas.setKey(spot.cell, close ? nearest! : spot.color)
    recovered++
  }
  return corrected + restore.length + recovered
}

/**
 * One call from a snapped grid to a finished sprite: cuts a flat backdrop, then makes the
 * outline what the art drew — the same thickness all the way around, closed, with no
 * stubs, no doubled lines and no background showing through.
 *
 * Give it the `source` the grid came from for the best result.
 *
 * @example
 * ```ts
 * const grid = snap(image, { output: 'resized' })
 * const sprite = cleanSprite(grid, {
 *   source: { image, colCuts: grid.sourceColCuts, rowCuts: grid.sourceRowCuts },
 * })
 * ```
 */
export function cleanSprite(input: ImageLike, options: CleanSpriteOptions = {}): CleanSpriteResult {
  const { width, height } = input
  const { source } = options
  let data = input.data
  let background: [number, number, number] | null = null
  let tolerance = 0
  let backgroundRemoved = 0

  const hadTransparency = new LineCanvas(input).hasTransparency()
  if (!hadTransparency && options.background !== false) {
    const cut = removeBackground(input, {
      color: Array.isArray(options.background) ? options.background : undefined,
      tolerance: options.tolerance,
      pockets: false,
    })
    if (cut.background && cut.removedPixels > 0) {
      data = cut.data
      background = cut.background
      tolerance = cut.tolerance
      backgroundRemoved = cut.removedPixels
    }
  }

  const canvas = new LineCanvas({ data, width, height })
  canvas.inkThreshold = options.inkThreshold ?? canvas.detectInk()

  let evidence: SourceEvidence | undefined
  let cellsCorrected = 0
  const usable =
    source &&
    source.image?.data &&
    canvas.inkThreshold !== null &&
    source.colCuts.length === width + 1 &&
    source.rowCuts.length === height + 1
  if (usable) {
    // A sprite that arrived already cut still has its backdrop in the source.
    const sourceBackdrop =
      background ??
      (sourceHasTransparency(source.image) ? null : detectSourceBackdrop(source.image))
    if (background || hadTransparency) {
      if (sourceBackdrop || sourceHasTransparency(source.image)) {
        evidence = measureSource(source, {
          background: sourceBackdrop,
          tolerance: background ? tolerance : SOURCE_BACKDROP_TOLERANCE,
          inkThreshold: canvas.inkThreshold!,
        })
        cellsCorrected = rebuildSilhouette(
          canvas,
          evidence,
          background ? { color: background, tolerance } : null,
          !hadTransparency,
        )
      }
    }
  }

  if (background) {
    // With the source, a walled-in region is a gap only when it shows the backdrop itself.
    const showsBackdrop = evidence
      ? (cells: number[]) =>
          cells.reduce((sum, i) => sum + evidence.backdropMatch[i], 0) / cells.length >=
          POCKET_BACKDROP_MATCH
      : undefined
    backgroundRemoved += clearBackgroundPockets(
      canvas.px,
      width,
      height,
      background,
      tolerance,
      showsBackdrop,
    )
  }
  const stats = refineCanvas(canvas, options, evidence)
  return {
    data: canvas.px,
    width,
    height,
    background,
    tolerance,
    stats: { ...stats, backgroundRemoved, cellsCorrected },
  }
}
