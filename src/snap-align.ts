/**
 * Fits the grid lines to where the art's pixels actually are.
 *
 * A grid counted from the image corner is only right when the art starts exactly at that
 * corner. A sprite drawn anywhere on a flat backdrop is usually offset by part of a cell,
 * and then every line runs through the middle of the art's pixels. Here the lines of one
 * axis are moved (one shared offset) and spaced (one shared step) so that they fall on the
 * edges between pixels, which is where the colors change.
 */

const OPAQUE = 128
/** Share of the image border one color must hold for the backdrop to count as flat. */
const FLAT_BORDER_SHARE = 0.6
/** How far the step may move from the detected cell size. */
const STEP_RANGE = 0.07
const STEP_INCREMENT = 0.01
const PHASE_INCREMENT = 0.25
/** A fit must put this much more edge on the lines than the cuts in use do. */
const MIN_COVERAGE_GAIN = 0.05
/** Cell sizes on the two axes within this share of each other mean square pixels. */
const SQUARE_TOLERANCE = 0.1
/** An edge cell narrower than this share of a cell is merged into its neighbor. */
const MIN_EDGE_CELL = 0.5

/** The image border is mostly transparent or mostly one color: a sprite, not a scene. */
export function hasFlatBackdrop(data: Uint8ClampedArray, width: number, height: number): boolean {
  const buckets = new Map<number, number>()
  let samples = 0
  const sample = (i: number) => {
    const o = i * 4
    samples++
    // Transparent pixels share one bucket; colors are bucketed by their top 4 bits.
    const bucket =
      data[o + 3] < OPAQUE
        ? -1
        : ((data[o] >> 4) << 8) | ((data[o + 1] >> 4) << 4) | (data[o + 2] >> 4)
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1)
  }
  for (let x = 0; x < width; x++) {
    sample(x)
    sample((height - 1) * width + x)
  }
  for (let y = 1; y < height - 1; y++) {
    sample(y * width)
    sample(y * width + width - 1)
  }
  let best = 0
  for (const count of buckets.values()) best = Math.max(best, count)
  return samples > 0 && best >= samples * FLAT_BORDER_SHARE
}

/** Smallest color step (summed over RGB) that counts as an edge between two pixels of the art. */
const DOT_EDGE_CONTRAST = 48
/** Runs shorter than this are antialiasing, not pixels of the art. */
const MIN_DOT_RUN = 3
const MAX_DOT_RUN = 256
/** The most common run must hold this share of all runs to be trusted as the pixel size. */
const MIN_DOT_SHARE = 0.12
const MIN_DOT_RUNS = 50
/** Below this the art is a detailed illustration, and runs say little about its grid. */
const MIN_DOT_SIZE = 6

/**
 * The size of the art's pixels, read straight off the image: the most common distance
 * between two color changes along rows and columns. Returns `null` when no distance stands
 * out, or the pixels are too small for this to be reliable.
 */
export function measureDotSize(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): number | null {
  const counts = new Float64Array(MAX_DOT_RUN + 2)
  let total = 0
  const differs = (a: number, b: number) =>
    Math.abs(data[a] - data[b]) +
      Math.abs(data[a + 1] - data[b + 1]) +
      Math.abs(data[a + 2] - data[b + 2]) +
      Math.abs(data[a + 3] - data[b + 3]) >
    DOT_EDGE_CONTRAST
  const add = (run: number) => {
    if (run < MIN_DOT_RUN || run > MAX_DOT_RUN) return
    counts[run]++
    total++
  }
  for (let y = 0; y < height; y += 2) {
    let last = -1
    for (let x = 1; x < width; x++) {
      if (!differs((y * width + x) * 4, (y * width + x - 1) * 4)) continue
      if (last >= 0) add(x - last)
      last = x
    }
  }
  for (let x = 0; x < width; x += 2) {
    let last = -1
    for (let y = 1; y < height; y++) {
      if (!differs((y * width + x) * 4, ((y - 1) * width + x) * 4)) continue
      if (last >= 0) add(y - last)
      last = y
    }
  }
  if (total < MIN_DOT_RUNS) return null

  // The mode over a 3-px window, so 15/16/17 count as one size.
  let center = 0
  let best = 0
  for (let run = MIN_DOT_RUN; run <= MAX_DOT_RUN; run++) {
    const windowed = counts[run - 1] + counts[run] + counts[run + 1]
    if (windowed > best) {
      best = windowed
      center = run
    }
  }
  if (best < total * MIN_DOT_SHARE) return null
  const dot =
    ((center - 1) * counts[center - 1] +
      center * counts[center] +
      (center + 1) * counts[center + 1]) /
    best
  return dot >= MIN_DOT_SIZE ? dot : null
}

/** Share of the profile's edge mass that lies within 1 px of the given lines. */
function coverage(profile: Float64Array, prefix: Float64Array, lines: number[]): number {
  const total = prefix[profile.length]
  if (total <= 0) return 0
  let on = 0
  let covered = -1
  for (const line of lines) {
    const start = Math.max(covered + 1, Math.round(line) - 1)
    const end = Math.min(profile.length - 1, Math.round(line) + 1)
    if (end < start) continue
    on += prefix[end + 1] - prefix[start]
    covered = end
  }
  return on / total
}

interface Axis {
  profile: Float64Array
  prefix: Float64Array
  limit: number
  cellSize: number
  /** How much edge the cuts in use right now already catch. */
  current: number
}

function prepareAxis(profile: Float64Array, limit: number, current: readonly number[]): Axis {
  const prefix = new Float64Array(profile.length + 1)
  for (let i = 0; i < profile.length; i++) prefix[i + 1] = prefix[i] + profile[i]
  return {
    profile,
    prefix,
    limit,
    cellSize: limit / (current.length - 1),
    current: coverage(profile, prefix, [...current]),
  }
}

/** The offset that puts the most edge on lines `step` apart, and how much that is. */
function bestPhase(axis: Axis, step: number) {
  let best = { coverage: -1, phase: 0 }
  const lines: number[] = []
  for (let phase = 0; phase < step; phase += PHASE_INCREMENT) {
    lines.length = 0
    for (let position = phase; position <= axis.limit; position += step) lines.push(position)
    const score = coverage(axis.profile, axis.prefix, lines)
    if (score > best.coverage) best = { coverage: score, phase }
  }
  return best
}

function buildCuts(limit: number, step: number, phase: number): number[] {
  const cuts = [0]
  for (let position = phase; position < limit; position += step) {
    const cut = Math.round(position)
    if (cut > cuts[cuts.length - 1]) cuts.push(cut)
  }
  if (cuts[cuts.length - 1] !== limit) cuts.push(limit)
  // A sliver left over at either end is backdrop: it joins the cell next to it.
  const minimum = step * MIN_EDGE_CELL
  if (cuts.length > 2 && cuts[1] - cuts[0] < minimum) cuts.splice(1, 1)
  if (cuts.length > 2 && cuts[cuts.length - 1] - cuts[cuts.length - 2] < minimum) {
    cuts.splice(cuts.length - 2, 1)
  }
  return cuts
}

/**
 * Cell boundaries for both axes, fitted to the edge profiles: one step for both axes, and
 * an offset of its own for each. Returns
 * `null` when no fit is clearly better than the cuts in use (`currentCols`, `currentRows`).
 */
export function fitGridLines(
  colProfile: Float64Array,
  rowProfile: Float64Array,
  width: number,
  height: number,
  currentCols: readonly number[],
  currentRows: readonly number[],
): { colCuts: number[]; rowCuts: number[] } | null {
  const cols = currentCols.length - 1
  const rows = currentRows.length - 1
  if (cols < 2 || rows < 2 || width < cols * 2 || height < rows * 2) return null
  const x = prepareAxis(colProfile, width, currentCols)
  const y = prepareAxis(rowProfile, height, currentRows)

  // The art's pixels are square, so both axes share one step. The two cell sizes can start a
  // little apart (each comes from a rounded cell count); the search covers both. Art that
  // was stretched has pixels that are not square: each axis then keeps its own size, scaled
  // together.
  const square =
    Math.abs(x.cellSize - y.cellSize) <= Math.min(x.cellSize, y.cellSize) * SQUARE_TOLERANCE
  const ratioX = square ? 1 : x.cellSize
  const ratioY = square ? 1 : y.cellSize
  const lowest = square ? Math.min(x.cellSize, y.cellSize) * (1 - STEP_RANGE) : 1 - STEP_RANGE
  const highest = square ? Math.max(x.cellSize, y.cellSize) * (1 + STEP_RANGE) : 1 + STEP_RANGE
  const increment = square ? STEP_INCREMENT : STEP_INCREMENT / Math.min(x.cellSize, y.cellSize)

  let best = { coverage: -1, stepX: x.cellSize, stepY: y.cellSize, phaseX: 0, phaseY: 0 }
  for (let value = lowest; value <= highest; value += increment) {
    const fitX = bestPhase(x, value * ratioX)
    const fitY = bestPhase(y, value * ratioY)
    const score = fitX.coverage + fitY.coverage
    if (score > best.coverage) {
      best = {
        coverage: score,
        stepX: value * ratioX,
        stepY: value * ratioY,
        phaseX: fitX.phase,
        phaseY: fitY.phase,
      }
    }
  }
  if (best.coverage < x.current + y.current + MIN_COVERAGE_GAIN * 2) return null

  const colCuts = buildCuts(width, best.stepX, best.phaseX)
  const rowCuts = buildCuts(height, best.stepY, best.phaseY)
  return colCuts.length > 2 && rowCuts.length > 2 ? { colCuts, rowCuts } : null
}
