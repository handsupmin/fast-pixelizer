import { labDistance, rgbToOklab } from './color'
import type { ImageLike } from './index'
import type { CellEvidence } from './lines'

/** The image a grid was sampled from, with the cell boundaries used to sample it. */
export interface SourceGuide {
  /**
   * The source image. Kept as its own field so a browser `ImageData` can be passed as is
   * (spreading an `ImageData` copies nothing: its fields live on the prototype).
   */
  image: ImageLike
  /** Column boundaries in `image`, one more than the grid has columns. */
  colCuts: number[]
  /** Row boundaries in `image`, one more than the grid has rows. */
  rowCuts: number[]
}

export interface SourceMeasureOptions {
  /** Backdrop color of the source, or `null` when its background is already transparent. */
  background: [number, number, number] | null
  /** OKLab distance from `background` that still counts as backdrop. */
  tolerance: number
  /** OKLab lightness at or below which a pixel is line ink. */
  inkThreshold: number
}

export interface SourceHighlight {
  /** The cell that holds most of the spot. */
  cell: number
  /** Every cell the spot touches. */
  cells: number[]
  /** The spot's color as an RGB key. */
  color: number
}

export interface SourceEvidence extends CellEvidence {
  /** Share of each cell's source pixels that belong to the art (not backdrop). */
  subject: Float32Array
  /**
   * Of each cell's backdrop-colored pixels, the share that matches the backdrop exactly
   * rather than loosely. A gap that shows the backdrop is high; white cloth is low.
   */
  backdropMatch: Float32Array
  /**
   * Small bright spots inside the art (an eye shine, a sparkle) that are smaller than a cell
   * or split between cells, so a per-cell vote can lose them entirely.
   */
  highlights: SourceHighlight[]
  /** Where the ink sits inside each cell, from −0.5 to 0.5 on each axis (0 = centered). */
  inkOffsetX: Float32Array
  inkOffsetY: Float32Array
}

const OPAQUE = 128
/** The source backdrop carries noise and antialiasing the grid has already averaged away. */
const MIN_SOURCE_TOLERANCE = 0.06
/** Source lines carry noise and soft edges that the grid's flat colors do not. */
const SOURCE_INK_MARGIN = 0.06
const PIXEL_BG = 1
const PIXEL_INK = 2
/** Backdrop-colored but walled off from the backdrop: a white highlight, or a closed gap. */
const PIXEL_PALE = 3
/** Antialiased pixels between backdrop and line, as a share of a cell. */
const MAX_EDGE_BLUR = 0.3
const THICKNESS_QUANTILE = 0.35
/** OKLab distance within which a pixel is the backdrop itself, not just a similar light color. */
const EXACT_BACKDROP_TOLERANCE = 0.012
const PIXEL_EXACT = 4
/** A highlight is between these many cells in area, and fills this much of its main cell. */
const HIGHLIGHT_MIN_AREA = 0.2
const HIGHLIGHT_MAX_AREA = 2.5
const HIGHLIGHT_MIN_SHARE = 0.2

/**
 * Reads, for every grid cell, what the source actually holds there: how much of the cell
 * is backdrop, how much is line ink, where that ink sits, and how thick the outline is.
 * Everything a cell-by-cell majority vote throws away.
 */
export function measureSource(guide: SourceGuide, options: SourceMeasureOptions): SourceEvidence {
  const { colCuts, rowCuts } = guide
  const { data, width, height } = guide.image
  const cols = colCuts.length - 1
  const rows = rowCuts.length - 1
  const total = width * height

  // Classify every source pixel once: backdrop candidate, ink, or other.
  const flags = new Uint8Array(total)
  const byColor = new Map<number, number>()
  const backdrop = options.background
    ? rgbToOklab(options.background[0], options.background[1], options.background[2])
    : null
  const tolerance = Math.max(options.tolerance, MIN_SOURCE_TOLERANCE)
  const inkThreshold = options.inkThreshold + SOURCE_INK_MARGIN
  const candidate = new Uint8Array(total)
  const exact = new Uint8Array(total)
  for (let i = 0; i < total; i++) {
    const o = i * 4
    if (data[o + 3] < OPAQUE) {
      flags[i] = PIXEL_BG
      continue
    }
    const key = (data[o] << 16) | (data[o + 1] << 8) | data[o + 2]
    let kind = byColor.get(key)
    if (kind === undefined) {
      const lab = rgbToOklab(data[o], data[o + 1], data[o + 2])
      kind = 0
      const distance = backdrop ? labDistance(lab, backdrop) : Infinity
      if (distance <= EXACT_BACKDROP_TOLERANCE) kind = PIXEL_EXACT
      else if (distance <= tolerance) kind = PIXEL_BG
      else if (lab[0] <= inkThreshold) kind = PIXEL_INK
      byColor.set(key, kind)
    }
    if (kind === PIXEL_EXACT) {
      candidate[i] = 1
      exact[i] = 1
    } else if (kind === PIXEL_BG) candidate[i] = 1
    else flags[i] = kind
  }

  // Backdrop is only what connects to the image border; the same color inside the art stays.
  if (backdrop) {
    const stack: number[] = []
    const seed = (i: number) => {
      if (candidate[i]) {
        candidate[i] = 0
        flags[i] = PIXEL_BG
        stack.push(i)
      }
    }
    for (let x = 0; x < width; x++) {
      seed(x)
      seed((height - 1) * width + x)
    }
    for (let y = 0; y < height; y++) {
      seed(y * width)
      seed(y * width + width - 1)
    }
    while (stack.length) {
      const cur = stack.pop()!
      const x = cur % width
      if (x > 0) seed(cur - 1)
      if (x < width - 1) seed(cur + 1)
      if (cur >= width) seed(cur - width)
      if (cur < total - width) seed(cur + width)
    }
    for (let i = 0; i < total; i++) if (candidate[i]) flags[i] = PIXEL_PALE
  }

  const subject = new Float32Array(cols * rows)
  const ink = new Float32Array(cols * rows)
  const fill = new Float32Array(cols * rows)
  const backdropMatch = new Float32Array(cols * rows)
  const inkOffsetX = new Float32Array(cols * rows)
  const inkOffsetY = new Float32Array(cols * rows)
  for (let row = 0; row < rows; row++) {
    const y0 = rowCuts[row]
    const y1 = rowCuts[row + 1]
    for (let col = 0; col < cols; col++) {
      const x0 = colCuts[col]
      const x1 = colCuts[col + 1]
      let count = 0
      let bg = 0
      let dark = 0
      let pale = 0
      let paleExact = 0
      let sumX = 0
      let sumY = 0
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const kind = flags[y * width + x]
          count++
          if (kind === PIXEL_BG) bg++
          else if (kind === PIXEL_PALE) {
            pale++
            if (exact[y * width + x]) paleExact++
          } else if (kind === PIXEL_INK) {
            dark++
            sumX += x
            sumY += y
          }
        }
      }
      if (!count) continue
      const cell = row * cols + col
      subject[cell] = (count - bg) / count
      ink[cell] = dark / count
      fill[cell] = (count - bg - dark - pale) / count
      if (pale) backdropMatch[cell] = paleExact / pale
      if (dark) {
        inkOffsetX[cell] = (sumX / dark + 0.5 - (x0 + x1) / 2) / Math.max(1, x1 - x0)
        inkOffsetY[cell] = (sumY / dark + 0.5 - (y0 + y1) / 2) / Math.max(1, y1 - y0)
      }
    }
  }

  const fillColors = new Map<number, number | null>()
  const fillColor = (cell: number) => {
    let color = fillColors.get(cell)
    if (color !== undefined) return color
    const col = cell % cols
    const row = (cell - col) / cols
    // Bucket by the top 4 bits per channel, then average the winning bucket. Backdrop-colored
    // pixels only count when the cell holds nothing else (a white highlight).
    color = null
    for (const wanted of [0, PIXEL_PALE]) {
      const buckets = new Map<number, [number, number, number, number]>()
      for (let y = rowCuts[row]; y < rowCuts[row + 1]; y++) {
        for (let x = colCuts[col]; x < colCuts[col + 1]; x++) {
          const i = y * width + x
          if (flags[i] !== wanted) continue
          const o = i * 4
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
      }
      let best = 0
      for (const [r, g, b, n] of buckets.values()) {
        if (n > best) {
          best = n
          color = (Math.round(r / n) << 16) | (Math.round(g / n) << 8) | Math.round(b / n)
        }
      }
      if (color !== null) break
    }
    fillColors.set(cell, color)
    return color
  }

  const cellSize = (width / cols + height / rows) / 2
  const highlights = findHighlights(data, flags, width, height, colCuts, rowCuts, cellSize)
  const thickness = measureSourceThickness(flags, width, height, cellSize)
  return {
    subject,
    ink,
    fill,
    backdropMatch,
    highlights,
    inkOffsetX,
    inkOffsetY,
    fillColor,
    thickness,
  }
}

/** Connected groups of backdrop-colored pixels inside the art that are about a cell in size. */
function findHighlights(
  data: Uint8ClampedArray,
  flags: Uint8Array,
  width: number,
  height: number,
  colCuts: number[],
  rowCuts: number[],
  cellSize: number,
): SourceHighlight[] {
  const cols = colCuts.length - 1
  const colOf = new Int32Array(width).fill(-1)
  const rowOf = new Int32Array(height).fill(-1)
  for (let c = 0; c < cols; c++) for (let x = colCuts[c]; x < colCuts[c + 1]; x++) colOf[x] = c
  for (let r = 0; r < rowCuts.length - 1; r++) {
    for (let y = rowCuts[r]; y < rowCuts[r + 1]; y++) rowOf[y] = r
  }
  const cellArea = cellSize * cellSize
  const seen = new Uint8Array(width * height)
  const out: SourceHighlight[] = []
  for (let start = 0; start < width * height; start++) {
    if (seen[start] || flags[start] !== PIXEL_PALE) continue
    const perCell = new Map<number, number>()
    let area = 0
    let r = 0
    let g = 0
    let b = 0
    const stack = [start]
    seen[start] = 1
    while (stack.length) {
      const cur = stack.pop()!
      const x = cur % width
      const y = (cur - x) / width
      area++
      r += data[cur * 4]
      g += data[cur * 4 + 1]
      b += data[cur * 4 + 2]
      if (colOf[x] >= 0 && rowOf[y] >= 0) {
        const cell = rowOf[y] * cols + colOf[x]
        perCell.set(cell, (perCell.get(cell) ?? 0) + 1)
      }
      const visit = (n: number) => {
        if (!seen[n] && flags[n] === PIXEL_PALE) {
          seen[n] = 1
          stack.push(n)
        }
      }
      if (x > 0) visit(cur - 1)
      if (x < width - 1) visit(cur + 1)
      if (y > 0) visit(cur - width)
      if (y < height - 1) visit(cur + width)
    }
    if (area < cellArea * HIGHLIGHT_MIN_AREA || area > cellArea * HIGHLIGHT_MAX_AREA) continue
    let best = -1
    let bestCount = 0
    for (const [cell, count] of perCell) {
      if (count > bestCount) {
        best = cell
        bestCount = count
      }
    }
    if (best < 0 || bestCount < cellArea * HIGHLIGHT_MIN_SHARE) continue
    const color = (Math.round(r / area) << 16) | (Math.round(g / area) << 8) | Math.round(b / area)
    out.push({ cell: best, cells: [...perCell.keys()], color })
  }
  return out
}

/**
 * Walks in from the backdrop along rows and columns and measures how long the ink runs.
 * That run, in cells, is the outline thickness the art was drawn with.
 */
function measureSourceThickness(
  flags: Uint8Array,
  width: number,
  height: number,
  cellSize: number,
): number | null {
  const step = Math.max(1, Math.floor(cellSize / 3))
  const blur = Math.max(1, Math.round(cellSize * MAX_EDGE_BLUR))
  const longest = Math.round(cellSize * 6)
  const runs: number[] = []
  let entries = 0
  const scan = (start: number, stride: number, length: number) => {
    for (let p = 1; p < length; p++) {
      const prev = start + (p - 1) * stride
      const cur = start + p * stride
      if (flags[prev] !== PIXEL_BG || flags[cur] === PIXEL_BG) continue
      entries++
      let skip = 0
      while (p + skip < length && skip < blur && flags[cur + skip * stride] !== PIXEL_INK) skip++
      let run = 0
      while (p + skip + run < length && flags[cur + (skip + run) * stride] === PIXEL_INK) run++
      if (run > 0 && run <= longest) runs.push(run)
    }
  }
  for (let y = 0; y < height; y += step) scan(y * width, 1, width)
  for (let x = 0; x < width; x += step) scan(x, width, height)
  // Most ways into the art must cross ink, or it is not outlined art.
  if (entries < 16 || runs.length < entries * 0.45) return null
  // A step in the outline is crossed at an angle and reads thicker than the line is, so
  // the thickness is taken from the thinner crossings.
  runs.sort((a, b) => a - b)
  return Math.max(1, runs[Math.floor(runs.length * THICKNESS_QUANTILE)] / cellSize)
}
