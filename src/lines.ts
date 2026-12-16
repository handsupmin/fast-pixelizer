import { createLabCache, labDistance, rgbKey } from './color'
import type { ImageLike } from './index'

/**
 * Line refinement for grid-level pixel art (one image pixel per art pixel), e.g. the
 * `output: 'resized'` result of `snap()` or `pixelate()`.
 *
 * AI art that gets snapped to a grid keeps its outline, but the outline no longer sits
 * on the grid: it doubles up where a line straddles two cells, breaks where a cell sampled
 * the fill, and grows stray stubs. The passes below put it back the way the art was drawn:
 * the same thickness all the way around, the same corner style, closed, and nothing extra.
 *
 * 1. despeckle  — single noise pixels blend into their surroundings, pinholes are filled
 * 2. pruneSpurs — ink stubs that stick out past the outline are removed
 * 3. closeGaps  — breaks in the outline are closed (stray fill outside the line is trimmed)
 * 4. thickness  — the outline becomes `thickness` px wide everywhere; extra layers go
 * 5. corners    — every step of the outline uses one style: square (L-shaped) or diagonal
 *
 * Art without an outline is left without one, and areas that are dark by design (hair,
 * boots, pupils) are not touched.
 */
export type CornerStyle = 'square' | 'diagonal'

export interface RefineLinesOptions {
  /** Replace isolated noise pixels and tiny holes with their surroundings. @default true */
  despeckle?: boolean
  /** Remove short ink stubs that stick out of the outline. @default true */
  pruneSpurs?: boolean
  /** Close outline breaks along the silhouette (only for art that already has an outline). @default true */
  closeGaps?: boolean
  /**
   * Outline thickness in pixels. `'auto'` measures the art and keeps what it has
   * (1 stays 1, 2 stays 2). `false` leaves the thickness alone. @default 'auto'
   */
  thickness?: 'auto' | number | false
  /**
   * How the outline turns a corner: `'square'` keeps the L-shaped corner pixel, `'diagonal'`
   * removes it ("pixel-perfect" lines). `'auto'` keeps the style the art mostly uses.
   * `false` leaves corners alone. @default 'auto'
   */
  corners?: 'auto' | CornerStyle | false
  /**
   * OKLab lightness (0–1) at or below which an opaque pixel counts as line ink.
   * Detected from the silhouette when omitted.
   */
  inkThreshold?: number
}

export interface RefineLinesStats {
  /** Lightness threshold that was used for ink, or `null` when no line art was found. */
  inkThreshold: number | null
  /** Outline thickness that was applied, or `null` when the art has no outline. */
  thickness: number | null
  /** Corner style that was applied, or `null` when corners were left alone. */
  corners: CornerStyle | null
  specksRemoved: number
  holesFilled: number
  spursRemoved: number
  gapsClosed: number
  halosTrimmed: number
  pixelsThinned: number
  cornersAdded: number
  cornersRemoved: number
}

export interface RefineLinesResult {
  data: Uint8ClampedArray
  width: number
  height: number
  stats: RefineLinesStats
}

/**
 * What the source image says about each grid cell. With it the refinement stops guessing:
 * a cell is outline when the source has ink there, not when its neighbors suggest it.
 */
export interface CellEvidence {
  /** Share of the cell's source pixels that are line ink (0–1). */
  ink: Float32Array
  /** Share that is art but not ink (0–1). */
  fill: Float32Array
  /** The cell's dominant non-ink color in the source as an RGB key, or `null`. */
  fillColor: (cell: number) => number | null
  /** Outline thickness measured in the source, in cells. `null` when it has no outline. */
  thickness: number | null
}

const OPAQUE = 128
/** Ink components smaller than this are details (eyes, buttons) and are never thinned. */
export const MIN_STROKE_COMPONENT = 12
/** Outline coverage below this means the art is not outline-style: do not invent an outline. */
export const OUTLINE_STYLE_COVERAGE = 0.45
export const MAX_THICKNESS = 4
const DESPECKLE_MAX_DISTANCE = 0.12
const SHADE_MERGE_DISTANCE = 0.06
/** Enclosed transparent holes up to this size are gaps between lines, not real openings. */
const MAX_HOLE_SIZE = 3
/**
 * Ink stubs up to this many pixels per unit of thickness are pruned. Anything longer that
 * runs outside the outline is its outer layer, and the layer behind it is trimmed instead.
 */
const MAX_SPUR_SIZE = 3
/** A layer of the silhouette is outline when at least this share of it is ink. */
const OUTLINE_LAYER_SHARE = 0.5
/** A cell is outline when at least this share of its source pixels is ink. */
export const EVIDENCE_INK_SHARE = 0.3
/** Above this share the source really has ink there: never thinned away. */
export const EVIDENCE_SOLID_INK = 0.75
/** Share of a corner cell the source line must cover to count as a drawn corner. */
const CORNER_INK_SHARE = 0.2
/** Art is square-cornered when at least this share of its outline steps have the corner. */
const SQUARE_CORNER_SHARE = 0.4
/** Ink a cell needs to be the missing link between two ends of the outline. */
const EVIDENCE_BRIDGE_INK = 0.2
/** Mean ink share above which a short stub is something the source drew on purpose. */
const EVIDENCE_DRAWN_INK = 0.4
const MIN_INK_THRESHOLD = 0.18
const UNREACHED = 0xffff

// Clockwise from north: N, NE, E, SE, S, SW, W, NW
export const RING: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
]
export const DIRS4: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
]

export class LineCanvas {
  readonly px: Uint8ClampedArray
  readonly width: number
  readonly height: number
  readonly lab = createLabCache()
  inkThreshold: number | null = null

  constructor(input: ImageLike) {
    this.width = input.width
    this.height = input.height
    this.px = new Uint8ClampedArray(input.data)
    // Hard alpha: pixel art is either there or not.
    for (let i = 0; i < this.px.length; i += 4) {
      if (this.px[i + 3] >= OPAQUE) this.px[i + 3] = 255
      else this.px[i] = this.px[i + 1] = this.px[i + 2] = this.px[i + 3] = 0
    }
  }

  get total() {
    return this.width * this.height
  }

  at(x: number, y: number) {
    return x < 0 || y < 0 || x >= this.width || y >= this.height ? -1 : y * this.width + x
  }

  opaque(i: number) {
    return i >= 0 && this.px[i * 4 + 3] >= OPAQUE
  }

  /** Transparent and inside the image. Out of bounds is *not* transparent (sprites may touch edges). */
  clear(i: number) {
    return i >= 0 && this.px[i * 4 + 3] < OPAQUE
  }

  key(i: number) {
    return rgbKey(this.px, i * 4)
  }

  lightness(i: number) {
    return this.lab(this.key(i))[0]
  }

  ink(i: number) {
    return this.inkThreshold !== null && this.opaque(i) && this.lightness(i) <= this.inkThreshold
  }

  fill(i: number) {
    return this.opaque(i) && !this.ink(i)
  }

  setKey(i: number, key: number) {
    const o = i * 4
    this.px[o] = (key >> 16) & 0xff
    this.px[o + 1] = (key >> 8) & 0xff
    this.px[o + 2] = key & 0xff
    this.px[o + 3] = 255
  }

  erase(i: number) {
    this.px.fill(0, i * 4, i * 4 + 4)
  }

  hasTransparency() {
    for (let i = 0; i < this.total; i++) if (!this.opaque(i)) return true
    return false
  }

  touchesClear(i: number) {
    const x = i % this.width
    const y = (i - x) / this.width
    return DIRS4.some(([dx, dy]) => this.clear(this.at(x + dx, y + dy)))
  }

  /** Opaque pixels with a transparent 4-neighbor. */
  silhouette(): number[] {
    const out: number[] = []
    for (let i = 0; i < this.total; i++) {
      if (this.opaque(i) && this.touchesClear(i)) out.push(i)
    }
    return out
  }

  /** Share of the silhouette that is ink, or `null` without a silhouette. */
  outlineCoverage(): number | null {
    const edge = this.silhouette()
    if (!edge.length) return null
    return edge.filter((i) => this.ink(i)).length / edge.length
  }

  /**
   * Picks the lightness threshold that separates line ink from fill.
   * Outlined sprites have a dark silhouette, so the silhouette's dark end is the ink.
   * Without transparency, the darkest tail of the image is used instead.
   */
  detectInk(): number | null {
    const edge = this.silhouette()
    let values: number[]
    let percentile: number
    if (edge.length >= 16) {
      values = edge.map((i) => this.lightness(i))
      percentile = 0.3
    } else {
      values = []
      for (let i = 0; i < this.total; i++) {
        if (this.opaque(i)) values.push(this.lightness(i))
      }
      percentile = 0.04
    }
    if (values.length < 16) return null
    values.sort((a, b) => a - b)
    const reference = values[Math.floor(values.length * percentile)]
    if (reference > 0.42) return null
    // Pure black lines still vary a little from cell to cell: never cut closer than the floor.
    return Math.max(MIN_INK_THRESHOLD, Math.min(0.48, reference + 0.1))
  }

  /**
   * Steps from every opaque pixel to the nearest transparent one: 1 on the silhouette.
   * With 8 neighbors a pixel that touches transparency only diagonally is also 1.
   */
  depth(neighbors: 4 | 8): Uint16Array {
    const { width, height, total } = this
    const depth = new Uint16Array(total).fill(UNREACHED)
    let frontier: number[] = []
    for (let i = 0; i < total; i++) {
      if (!this.opaque(i)) {
        depth[i] = 0
        frontier.push(i)
      }
    }
    const dirs = neighbors === 8 ? RING : DIRS4
    while (frontier.length) {
      const next: number[] = []
      for (const cur of frontier) {
        const x = cur % width
        const y = (cur - x) / width
        for (const [dx, dy] of dirs) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
          const n = ny * width + nx
          if (depth[n] !== UNREACHED) continue
          depth[n] = depth[cur] + 1
          next.push(n)
        }
      }
      frontier = next
    }
    return depth
  }

  /** Most frequent color among neighbors that pass `accept` (4-neighbors first, then 8). */
  majorityNeighbor(i: number, accept: (n: number) => boolean): number | null {
    const x = i % this.width
    const y = (i - x) / this.width
    for (const ring of [DIRS4, RING]) {
      const counts = new Map<number, number>()
      for (const [dx, dy] of ring) {
        const n = this.at(x + dx, y + dy)
        if (n < 0 || !accept(n)) continue
        const k = this.key(n)
        counts.set(k, (counts.get(k) ?? 0) + 1)
      }
      let best: number | null = null
      let bestCount = 0
      for (const [k, c] of counts) {
        if (c > bestCount) {
          best = k
          bestCount = c
        }
      }
      if (best !== null) return best
    }
    return null
  }

  /** 8-connected ink component size for every pixel (0 for non-ink). */
  inkComponentSizes(): Int32Array {
    const size = new Int32Array(this.total)
    for (const group of components(this, (i) => this.ink(i), RING)) {
      for (const i of group) size[i] = group.length
    }
    return size
  }

  /** Ink neighbors in RING order, as booleans. */
  inkRing(i: number): boolean[] {
    const x = i % this.width
    const y = (i - x) / this.width
    return RING.map(([dx, dy]) => this.ink(this.at(x + dx, y + dy)))
  }

  /** Most used ink color on the silhouette (any ink when the silhouette has none). */
  dominantInk(): number | null {
    const counts = new Map<number, number>()
    for (const i of this.silhouette()) {
      if (this.ink(i)) counts.set(this.key(i), (counts.get(this.key(i)) ?? 0) + 1)
    }
    if (!counts.size) {
      for (let i = 0; i < this.total; i++) {
        if (this.ink(i)) counts.set(this.key(i), (counts.get(this.key(i)) ?? 0) + 1)
      }
    }
    let best: number | null = null
    let bestCount = 0
    for (const [k, c] of counts) {
      if (c > bestCount) {
        best = k
        bestCount = c
      }
    }
    return best
  }
}

/** Connected groups of pixels that pass `accept`. */
export function components(
  c: LineCanvas,
  accept: (i: number) => boolean,
  dirs: readonly (readonly [number, number])[],
): number[][] {
  const seen = new Uint8Array(c.total)
  const groups: number[][] = []
  for (let start = 0; start < c.total; start++) {
    if (seen[start] || !accept(start)) continue
    const group: number[] = []
    const stack = [start]
    seen[start] = 1
    while (stack.length) {
      const cur = stack.pop()!
      group.push(cur)
      const x = cur % c.width
      const y = (cur - x) / c.width
      for (const [dx, dy] of dirs) {
        const n = c.at(x + dx, y + dy)
        if (n >= 0 && !seen[n] && accept(n)) {
          seen[n] = 1
          stack.push(n)
        }
      }
    }
    groups.push(group)
  }
  return groups
}

function despeckle(c: LineCanvas, stats: RefineLinesStats) {
  const snapshot = new LineCanvas({ data: c.px, width: c.width, height: c.height })
  snapshot.inkThreshold = c.inkThreshold
  const { width, height } = c
  for (let i = 0; i < width * height; i++) {
    if (snapshot.clear(i)) continue
    const x = i % width
    const y = (i - x) / width

    const own = snapshot.key(i)
    let same = 0
    let clearCount = 0
    let edgeCount = 0
    const counts = new Map<number, number>()
    for (const [dx, dy] of RING) {
      const n = snapshot.at(x + dx, y + dy)
      if (n < 0) {
        edgeCount++
        continue
      }
      if (snapshot.clear(n)) {
        clearCount++
        continue
      }
      const k = snapshot.key(n)
      if (k === own) same++
      counts.set(k, (counts.get(k) ?? 0) + 1)
    }
    if (same > 0) continue

    // Floating speck in empty space.
    if (clearCount + edgeCount === 8 && clearCount >= 5) {
      c.erase(i)
      stats.specksRemoved++
      continue
    }

    let major = -1
    let majorCount = 0
    for (const [k, count] of counts) {
      if (count > majorCount) {
        major = k
        majorCount = count
      }
    }
    // Keep deliberate high-contrast single pixels (eye shines, sparkles).
    if (majorCount >= 5 && labDistance(c.lab(own), c.lab(major)) <= DESPECKLE_MAX_DISTANCE) {
      c.setKey(i, major)
      stats.specksRemoved++
      continue
    }

    // Shading noise: merge into the closest neighboring tone when it is nearly the same color.
    if (snapshot.ink(i)) continue
    const ownLab = c.lab(own)
    let closest = -1
    let closestDistance = Infinity
    for (const [k, count] of counts) {
      if (count < 2) continue
      const d = labDistance(ownLab, c.lab(k))
      if (d < closestDistance) {
        closest = k
        closestDistance = d
      }
    }
    if (closest < 0 || closestDistance > SHADE_MERGE_DISTANCE) continue
    if (snapshot.inkThreshold !== null && c.lab(closest)[0] <= snapshot.inkThreshold) continue
    c.setKey(i, closest)
    stats.specksRemoved++
  }
}

/**
 * Tiny enclosed transparent holes are not openings in the art: they are the leftover of
 * two lines that ran side by side. They take the color that surrounds them.
 */
function fillHoles(c: LineCanvas, stats: RefineLinesStats) {
  const { width, height } = c
  for (const group of components(c, (i) => c.clear(i), DIRS4)) {
    if (group.length > MAX_HOLE_SIZE) continue
    const counts = new Map<number, number>()
    let enclosed = true
    for (const i of group) {
      const x = i % width
      const y = (i - x) / width
      // A hole on the image border is open to the outside.
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) enclosed = false
      for (const [dx, dy] of DIRS4) {
        const n = c.at(x + dx, y + dy)
        if (n >= 0 && c.opaque(n)) counts.set(c.key(n), (counts.get(c.key(n)) ?? 0) + 1)
      }
    }
    if (!enclosed || !counts.size) continue
    const color = [...counts].sort((a, b) => b[1] - a[1])[0][0]
    for (const i of group) c.setKey(i, color)
    stats.holesFilled += group.length
  }
}

/**
 * The outline thickness the art was drawn with: how many layers in from the silhouette are
 * mostly ink. Layers are counted with diagonal steps, so a 1-px line with square corners
 * measures 1, not 2.
 */
export function measureThickness(c: LineCanvas): number | null {
  const depth = c.depth(8)
  const layers = MAX_THICKNESS + 1
  const size = new Array<number>(layers + 1).fill(0)
  const inked = new Array<number>(layers + 1).fill(0)
  for (let i = 0; i < c.total; i++) {
    const d = depth[i]
    if (d < 1 || d > layers) continue
    size[d]++
    if (c.ink(i)) inked[d]++
  }
  if (size[1] < 8) return null
  let thickness = 0
  while (
    thickness < layers &&
    size[thickness + 1] > 0 &&
    inked[thickness + 1] / size[thickness + 1] >= OUTLINE_LAYER_SHARE
  ) {
    thickness++
  }
  if (thickness === 0) return null
  // Ink all the way in is a dark body, not a thick line.
  return thickness > MAX_THICKNESS ? 1 : thickness
}

/**
 * Corner pixels are opaque pixels that reach transparency only diagonally, tucked between
 * two outline pixels. Square-cornered art inks them; diagonal ("pixel-perfect") art does not.
 */
export function cornerPixels(c: LineCanvas, thickness: number) {
  const depth4 = c.depth(4)
  const depth8 = c.depth(8)
  const out: number[] = []
  for (let i = 0; i < c.total; i++) {
    if (!c.opaque(i) || depth8[i] > thickness || depth4[i] <= thickness) continue
    const x = i % c.width
    const y = (i - x) / c.width
    let flanks = 0
    for (const [dx, dy] of DIRS4) {
      const n = c.at(x + dx, y + dy)
      if (n >= 0 && depth4[n] <= thickness && c.ink(n)) flanks++
    }
    if (flanks >= 2) out.push(i)
  }
  return out
}

export function measureCorners(
  c: LineCanvas,
  thickness: number,
  evidence?: CellEvidence,
): CornerStyle | null {
  const corners = cornerPixels(c, thickness)
  if (corners.length < 6) return null
  // In the source a square corner rarely fills its whole cell: the line only clips it.
  const inked = corners.filter(
    (i) => c.ink(i) || (evidence && evidence.ink[i] >= CORNER_INK_SHARE),
  ).length
  return inked / corners.length >= SQUARE_CORNER_SHARE ? 'square' : 'diagonal'
}

/** Most frequent ink color within a small window, falling back to `fallback`. */
export function nearbyInk(c: LineCanvas, i: number, fallback: number) {
  const x = i % c.width
  const y = (i - x) / c.width
  const counts = new Map<number, number>()
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const n = c.at(x + dx, y + dy)
      if (n < 0 || !c.ink(n)) continue
      const k = c.key(n)
      counts.set(k, (counts.get(k) ?? 0) + 3 - Math.max(Math.abs(dx), Math.abs(dy)))
    }
  }
  let best = fallback
  let bestCount = 0
  for (const [k, count] of counts) {
    if (count > bestCount) {
      best = k
      bestCount = count
    }
  }
  return best
}

/**
 * Ink that sticks out past the outline: farther than `thickness` from anything the outline
 * could be wrapping (fill, or a solid dark area). Only short stubs count; a long thin dark
 * part (a tail, an antenna) is real.
 */
export function findSpurs(c: LineCanvas, thickness: number): number[][] {
  const { width, height, total } = c
  const reach = new Uint16Array(total).fill(UNREACHED)
  let frontier: number[] = []
  for (let i = 0; i < total; i++) {
    if (!c.opaque(i)) continue
    let body = c.fill(i)
    if (!body) {
      // Solid dark mass: everything within `thickness` is ink.
      body = true
      const x = i % width
      const y = (i - x) / width
      for (let dy = -thickness; dy <= thickness && body; dy++) {
        for (let dx = -thickness; dx <= thickness; dx++) {
          if (!c.ink(c.at(x + dx, y + dy))) {
            body = false
            break
          }
        }
      }
    }
    if (body) {
      reach[i] = 0
      frontier.push(i)
    }
  }
  for (let step = 1; step <= thickness && frontier.length; step++) {
    const next: number[] = []
    for (const cur of frontier) {
      const x = cur % width
      const y = (cur - x) / width
      for (const [dx, dy] of RING) {
        const nx = x + dx
        const ny = y + dy
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
        const n = ny * width + nx
        if (reach[n] !== UNREACHED) continue
        reach[n] = step
        next.push(n)
      }
    }
    frontier = next
  }
  const stray = (i: number) => c.ink(i) && reach[i] === UNREACHED
  return components(c, stray, RING).filter(
    (group) => group.length <= MAX_SPUR_SIZE * thickness && !isPeak(c, group),
  )
}

/**
 * The single pixel on top of a pointed shape drawn with square corners: the outline steps
 * down on both sides of it. A bump on a flat stretch of line has no such steps.
 */
function isPeak(c: LineCanvas, group: number[]) {
  if (group.length !== 1) return false
  const i = group[0]
  const x = i % c.width
  const y = (i - x) / c.width
  const bases = DIRS4.filter(([dx, dy]) => c.ink(c.at(x + dx, y + dy)))
  if (bases.length !== 1) return false
  const [dx, dy] = bases[0]
  // Perpendicular to the way down: the two pixels beside the base, and the ones below them.
  for (const side of [-1, 1]) {
    const sx = x + dx + side * dy
    const sy = y + dy + side * dx
    if (!c.ink(c.at(sx, sy)) || !c.ink(c.at(sx + dx, sy + dy))) return false
  }
  return true
}

function pruneSpurs(
  c: LineCanvas,
  thickness: number,
  stats: RefineLinesStats,
  evidence?: CellEvidence,
) {
  for (const group of findSpurs(c, thickness)) {
    // Ink the source really draws there is a detail (a whisker, a claw, a nose), not a
    // sampling stub: with the source to check against, only faint leftovers are pruned.
    if (evidence) {
      const drawn = group.reduce((sum, i) => sum + evidence.ink[i], 0) / group.length
      if (drawn >= EVIDENCE_DRAWN_INK) continue
    }
    for (const i of group) c.erase(i)
    stats.spursRemoved += group.length
  }
}

/**
 * The outline band is every opaque pixel within `thickness` of transparency. This pass
 * makes the band ink wherever the art has an outline, and trims fill that sits outside it.
 */
function inkBand(
  c: LineCanvas,
  thickness: number,
  closeGaps: boolean,
  stats: RefineLinesStats,
  evidence?: CellEvidence,
) {
  const fallbackInk = c.dominantInk()
  if (fallbackInk === null) return
  for (let pass = 0; pass < 2; pass++) {
    const depth = c.depth(4)
    let changed = 0
    for (let i = 0; i < c.total; i++) {
      if (!c.fill(i) || depth[i] > thickness) continue
      const x = i % c.width
      const y = (i - x) / c.width

      // Fill outside a complete line (antialias halo, background residue): trim it.
      const halo =
        depth[i] === 1 &&
        DIRS4.some(([dx, dy]) => {
          if (!c.clear(c.at(x + dx, y + dy))) return false
          for (let step = 1; step <= thickness; step++) {
            if (!c.ink(c.at(x - dx * step, y - dy * step))) return false
          }
          return true
        })
      if (halo && !(evidence && evidence.fill[i] >= 0.5)) {
        c.erase(i)
        stats.halosTrimmed++
        changed++
        continue
      }
      if (!closeGaps) continue

      if (evidence) {
        // The source decides: outline here when the cell really carries ink, or carries
        // some and is the one cell missing between two ends of the line.
        const carries = evidence.ink[i] >= Math.max(EVIDENCE_INK_SHARE, evidence.fill[i])
        const bridges =
          evidence.ink[i] >= EVIDENCE_BRIDGE_INK && joinsLineEnds(c, depth, i, thickness)
        if (!carries && !bridges) continue
      } else {
        // Inking the edge of a 1–2 px wide part (a blade, a strand) would erase the part:
        // straight in from here, past the band, there must be fill.
        const hasBody = DIRS4.some(([dx, dy]) => {
          const outward = c.at(x + dx, y + dy)
          if (outward < 0 || depth[outward] >= depth[i]) return false
          for (let step = 1; step <= thickness; step++) {
            const inward = c.at(x - dx * step, y - dy * step)
            if (inward < 0 || !c.opaque(inward)) return false
            if (depth[inward] > thickness) return c.fill(inward)
          }
          return false
        })
        if (!hasBody || !outlineNearby(c, depth, i, thickness)) continue
      }
      c.setKey(i, nearbyInk(c, i, fallbackInk))
      stats.gapsClosed++
      changed++
    }
    if (!changed) return
  }
}

/**
 * `i` touches two separate stretches of outline that do not touch each other: inking it
 * joins them.
 */
function joinsLineEnds(c: LineCanvas, depth: Uint16Array, i: number, thickness: number) {
  const x = i % c.width
  const y = (i - x) / c.width
  const line = RING.map(([dx, dy]) => {
    const n = c.at(x + dx, y + dy)
    return n >= 0 && depth[n] <= thickness && c.ink(n)
  })
  let stretches = 0
  for (let k = 0; k < 8; k++) if (line[k] && !line[(k + 7) % 8]) stretches++
  return stretches >= 2
}

/** The outline exists on both sides of `i`: a break, not an edge that was left unlined. */
function outlineNearby(c: LineCanvas, depth: Uint16Array, i: number, thickness: number) {
  const x = i % c.width
  const y = (i - x) / c.width
  let band = 0
  let inked = 0
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const n = c.at(x + dx, y + dy)
      if (n < 0 || n === i || !c.opaque(n) || depth[n] > thickness) continue
      band++
      if (c.ink(n)) inked++
    }
  }
  return band > 0 && inked / band >= 0.4
}

/**
 * Ink right behind the outline band that leads nowhere deeper is a second layer of the
 * same line, not a detail: a line running beside the outline.
 */
export function findExtraLayers(c: LineCanvas, thickness: number, style: CornerStyle): number[] {
  const depth = c.depth(style === 'square' ? 8 : 4)
  const component = c.inkComponentSizes()
  const out: number[] = []
  for (let i = 0; i < c.total; i++) {
    if (!c.ink(i) || depth[i] !== thickness + 1) continue
    if (component[i] < MIN_STROKE_COMPONENT) continue
    const x = i % c.width
    const y = (i - x) / c.width
    let behindBand = false
    let leadsDeeper = false
    for (const [dx, dy] of RING) {
      const n = c.at(x + dx, y + dy)
      if (n < 0 || !c.ink(n)) continue
      if (depth[n] <= thickness) behindBand = true
      else if (depth[n] > thickness + 1) leadsDeeper = true
    }
    if (behindBand && !leadsDeeper) out.push(i)
  }
  // A second layer runs along the outline. One cell on its own is a detail that meets the
  // outline end on (a toe line, a tick mark), and stays.
  const picked = new Uint8Array(c.total)
  for (const i of out) picked[i] = 1
  return components(c, (i) => picked[i] === 1, RING)
    .filter((group) => group.length >= 2)
    .flat()
}

/** Extra layers take the fill color, so the outline is `thickness` px and no more. */
function trimExtraLayers(
  c: LineCanvas,
  thickness: number,
  style: CornerStyle,
  stats: RefineLinesStats,
  evidence?: CellEvidence,
) {
  const palette = evidence ? fillPalette(c) : null
  for (let iter = 0; iter < 3; iter++) {
    const picked: [number, number][] = []
    for (const i of findExtraLayers(c, thickness, style)) {
      if (evidence && evidence.ink[i] >= EVIDENCE_SOLID_INK) continue
      let color: number | null = null
      const sourceColor = evidence?.fillColor(i) ?? null
      if (sourceColor !== null && palette) color = nearestColor(c, palette, sourceColor)
      color ??= c.majorityNeighbor(i, (n) => c.fill(n))
      if (color !== null) picked.push([i, color])
    }
    if (!picked.length) return
    for (const [i, color] of picked) c.setKey(i, color)
    stats.pixelsThinned += picked.length
  }
}

/** Every non-ink color in the art. */
export function fillPalette(c: LineCanvas) {
  const keys = new Set<number>()
  for (let i = 0; i < c.total; i++) if (c.fill(i)) keys.add(c.key(i))
  return [...keys]
}

export function nearestColor(c: LineCanvas, palette: number[], key: number) {
  const target = c.lab(key)
  let best: number | null = null
  let bestDistance = Infinity
  for (const candidate of palette) {
    const d = labDistance(target, c.lab(candidate))
    if (d < bestDistance) {
      best = candidate
      bestDistance = d
    }
  }
  return best
}

/** Yokoi connectivity number for 8-connectivity: 1 means removing the pixel keeps ink connected. */
function yokoi8(ring: boolean[]) {
  let n = 0
  for (let k = 0; k < 8; k += 2) {
    const a = !ring[k]
    const b = !ring[(k + 1) % 8]
    const c = !ring[(k + 2) % 8]
    n += Number(a) - Number(a && b && c)
  }
  return n
}

/**
 * `i` is the elbow of an L-shaped step in a 1-px line: exactly two ink 4-neighbors, one
 * vertical and one horizontal, that are not already joined by a diagonal ink pixel, and
 * removing it keeps the line 8-connected. This is what "pixel-perfect" lines remove.
 */
export function isInkCorner(ring: boolean[]) {
  // RING indexes: N=0, E=2, S=4, W=6; diagonals in between.
  const orthogonal = [0, 2, 4, 6].filter((k) => ring[k])
  if (orthogonal.length !== 2) return false
  const [a, b] = orthogonal
  if (b - a === 4) return false // straight through, not a corner
  const between = b - a === 2 ? a + 1 : 7 // the diagonal between the two neighbors
  if (ring[between]) return false
  return yokoi8(ring) === 1
}

/**
 * Diagonal style: drop the elbow pixel of every L-shaped step in a 1-px outline. Only the
 * outline itself: shapes drawn inside the art (eyes, buttons) keep their corners.
 */
function removeCorners(c: LineCanvas, stats: RefineLinesStats) {
  const { width, height } = c
  const component = c.inkComponentSizes()
  const depth = c.depth(8)
  for (let i = 0; i < width * height; i++) {
    if (!c.ink(i) || component[i] < MIN_STROKE_COMPONENT || depth[i] > 1) continue
    const ring = c.inkRing(i)
    if (!isInkCorner(ring)) continue

    const x = i % width
    const y = (i - x) / width
    const others = RING.filter(
      (_, k) => (k === 0 || k === 2 || k === 4 || k === 6) && !ring[k],
    ).map(([dx, dy]) => c.at(x + dx, y + dy))
    if (others.length !== 2) continue
    if (others.every((n) => c.clear(n))) {
      c.erase(i)
    } else if (others.every((n) => c.fill(n))) {
      const k = c.majorityNeighbor(i, (n) => c.fill(n))
      if (k === null) continue
      c.setKey(i, k)
    } else {
      continue
    }
    stats.cornersRemoved++
  }
}

/** Square style: ink the pixel tucked into every step, so the outline is 4-connected. */
function addCorners(c: LineCanvas, thickness: number, stats: RefineLinesStats) {
  const fallbackInk = c.dominantInk()
  if (fallbackInk === null) return
  for (const i of cornerPixels(c, thickness)) {
    if (!c.fill(i)) continue
    c.setKey(i, nearbyInk(c, i, fallbackInk))
    stats.cornersAdded++
  }
}

export function emptyStats(inkThreshold: number | null): RefineLinesStats {
  return {
    inkThreshold,
    thickness: null,
    corners: null,
    specksRemoved: 0,
    holesFilled: 0,
    spursRemoved: 0,
    gapsClosed: 0,
    halosTrimmed: 0,
    pixelsThinned: 0,
    cornersAdded: 0,
    cornersRemoved: 0,
  }
}

/** Runs the passes on a canvas in place. `evidence` comes from the source image, when known. */
export function refineCanvas(
  canvas: LineCanvas,
  options: RefineLinesOptions = {},
  evidence?: CellEvidence,
): RefineLinesStats {
  const {
    despeckle: doDespeckle = true,
    pruneSpurs: doPruneSpurs = true,
    closeGaps = true,
    thickness: thicknessOption = 'auto',
    corners: cornersOption = 'auto',
  } = options
  if (canvas.inkThreshold === null) {
    canvas.inkThreshold = options.inkThreshold ?? canvas.detectInk()
  }
  const stats = emptyStats(canvas.inkThreshold)

  if (doDespeckle) {
    fillHoles(canvas, stats)
    despeckle(canvas, stats)
  }
  if (canvas.inkThreshold === null) return stats

  // No outline in the art: none is invented.
  const coverage = canvas.outlineCoverage()
  if (coverage === null || coverage < OUTLINE_STYLE_COVERAGE) return stats

  const measured = evidence?.thickness ?? measureThickness(canvas) ?? 1
  const wanted = typeof thicknessOption === 'number' ? thicknessOption : measured
  const thickness = Math.max(1, Math.min(MAX_THICKNESS, Math.round(wanted)))
  stats.thickness = thickness
  const style: CornerStyle | null =
    cornersOption === false
      ? null
      : cornersOption === 'auto'
        ? (measureCorners(canvas, thickness, evidence) ?? 'square')
        : cornersOption
  stats.corners = style

  if (doPruneSpurs) pruneSpurs(canvas, thickness, stats, evidence)
  inkBand(canvas, thickness, closeGaps, stats, evidence)
  if (thicknessOption !== false) {
    trimExtraLayers(canvas, thickness, style ?? 'square', stats, evidence)
  }
  if (style === 'square') addCorners(canvas, thickness, stats)
  else if (style === 'diagonal' && thickness === 1) removeCorners(canvas, stats)
  if (doPruneSpurs) pruneSpurs(canvas, thickness, stats, evidence)
  if (doDespeckle) fillHoles(canvas, stats)
  return stats
}

/**
 * Cleans the line work of grid-level pixel art: a closed outline of one even thickness,
 * one corner style, no stubs, no single-pixel noise.
 *
 * @example
 * ```ts
 * const grid = snap(imageData, { output: 'resized' })
 * const clean = refineLines(grid)
 * ```
 */
export function refineLines(input: ImageLike, options: RefineLinesOptions = {}): RefineLinesResult {
  const canvas = new LineCanvas(input)
  canvas.inkThreshold = options.inkThreshold ?? canvas.detectInk()
  const stats = refineCanvas(canvas, options)
  return { data: canvas.px, width: canvas.width, height: canvas.height, stats }
}
