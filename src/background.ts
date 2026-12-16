import { createLabCache, labDistance, rgbKey } from './color'
import type { ImageLike } from './index'

export interface RemoveBackgroundOptions {
  /** Background color. Detected from the image border when omitted. */
  color?: [number, number, number]
  /** OKLab distance (0–1) that still counts as background. Detected from the border noise when omitted. */
  tolerance?: number
  /** Only remove background connected to the image border. @default true */
  contiguous?: boolean
  /**
   * Also clear enclosed background pockets that are walled in by line art
   * (the gap between an arm and the body). @default true
   */
  pockets?: boolean
}

export interface RemoveBackgroundResult {
  data: Uint8ClampedArray
  width: number
  height: number
  /** Background color that was removed, or `null` when no flat background was found. */
  background: [number, number, number] | null
  tolerance: number
  removedPixels: number
}

const OPAQUE = 128
/** Share of the border that must match one color before it is treated as a backdrop. */
const MIN_BORDER_DOMINANCE = 0.6
const POCKET_MIN_SIZE = 4
/** Real gaps are walled by line ink almost all the way around; armor highlights are not. */
const POCKET_INK_SHARE = 0.7
const POCKET_INK_CONTRAST = 0.35
const POCKET_MAX_CELLS = 24
const POCKET_MAX_SHARE = 0.02
const POCKET_INK_CEILING = 0.35
/**
 * A detected backdrop is open space. When this share of what the fill reached is narrow
 * channel (it crept through the cracks between rocks of a textured scene), it is not one.
 */
const MAX_BACKDROP_RAGGEDNESS = 0.25

function borderIndices(width: number, height: number) {
  const out: number[] = []
  for (let x = 0; x < width; x++) {
    out.push(x)
    if (height > 1) out.push((height - 1) * width + x)
  }
  for (let y = 1; y < height - 1; y++) {
    out.push(y * width)
    if (width > 1) out.push(y * width + width - 1)
  }
  return out
}

/**
 * Removes a flat backdrop (white, magenta, any solid color) with a hard alpha cutoff:
 * every pixel ends fully opaque or fully transparent, as pixel art should.
 */
export function removeBackground(
  input: ImageLike,
  options: RemoveBackgroundOptions = {},
): RemoveBackgroundResult {
  const { width, height } = input
  const data = new Uint8ClampedArray(input.data)
  const total = width * height
  const lab = createLabCache()
  const opaque = (i: number) => data[i * 4 + 3] >= OPAQUE
  const border = borderIndices(width, height)

  let color = options.color ?? null
  if (!color) {
    const counts = new Map<number, number>()
    for (const i of border) {
      if (!opaque(i)) continue
      const k = rgbKey(data, i * 4)
      counts.set(k, (counts.get(k) ?? 0) + 1)
    }
    const top = [...counts].sort((a, b) => b[1] - a[1])[0]
    if (top) color = [(top[0] >> 16) & 0xff, (top[0] >> 8) & 0xff, top[0] & 0xff]
  }
  const fail = { data, width, height, background: null, tolerance: 0, removedPixels: 0 }
  if (!color) return fail

  const target = lab((color[0] << 16) | (color[1] << 8) | color[2])
  const distance = (i: number) => labDistance(lab(rgbKey(data, i * 4)), target)

  let tolerance = options.tolerance
  if (tolerance === undefined) {
    const near = border.filter((i) => opaque(i)).map(distance)
    const matched = near.filter((d) => d < 0.1)
    if (!options.color && matched.length < border.length * MIN_BORDER_DOMINANCE) return fail
    matched.sort((a, b) => a - b)
    const p95 = matched.length ? matched[Math.floor(matched.length * 0.95)] : 0
    tolerance = Math.min(0.14, Math.max(0.03, p95 * 1.5))
  }

  const isBackground = (i: number) => !opaque(i) || distance(i) <= tolerance!
  const remove = new Uint8Array(total)
  const contiguous = options.contiguous ?? true
  if (contiguous) {
    const stack: number[] = []
    const seed = (i: number) => {
      if (!remove[i] && isBackground(i)) {
        remove[i] = 1
        stack.push(i)
      }
    }
    for (const i of border) seed(i)
    while (stack.length) {
      const cur = stack.pop()!
      const x = cur % width
      const y = (cur - x) / width
      if (x > 0) seed(cur - 1)
      if (x < width - 1) seed(cur + 1)
      if (y > 0) seed(cur - width)
      if (y < height - 1) seed(cur + width)
    }
    const detected = !options.color && options.tolerance === undefined
    if (detected && raggedness() > MAX_BACKDROP_RAGGEDNESS) return fail
  } else {
    for (let i = 0; i < total; i++) if (isBackground(i)) remove[i] = 1
  }

  /**
   * Share of the removed area that is narrow channel: not part of any fully removed 3×3
   * block (blocks may hang over the image border). A backdrop is open space; a fill that
   * crept through the cracks of a scene is almost all channel.
   */
  function raggedness() {
    const open = new Uint8Array(total)
    for (let cy = -1; cy <= height; cy++) {
      for (let cx = -1; cx <= width; cx++) {
        let all = true
        for (let dy = -1; dy <= 1 && all; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const x = cx + dx
            const y = cy + dy
            if (x < 0 || y < 0 || x >= width || y >= height) continue
            if (!remove[y * width + x]) {
              all = false
              break
            }
          }
        }
        if (!all) continue
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const x = cx + dx
            const y = cy + dy
            if (x >= 0 && y >= 0 && x < width && y < height) open[y * width + x] = 1
          }
        }
      }
    }
    let removed = 0
    let channel = 0
    for (let i = 0; i < total; i++) {
      if (!remove[i] || !opaque(i)) continue
      removed++
      if (!open[i]) channel++
    }
    return removed ? channel / removed : 0
  }

  let removedPixels = 0
  for (let i = 0; i < total; i++) {
    const o = i * 4
    if (remove[i] || !opaque(i)) {
      if (opaque(i)) removedPixels++
      data[o] = data[o + 1] = data[o + 2] = data[o + 3] = 0
    } else {
      data[o + 3] = 255
    }
  }
  if (contiguous && (options.pockets ?? true)) {
    removedPixels += clearBackgroundPockets(data, width, height, color, tolerance)
  }
  return { data, width, height, background: color, tolerance, removedPixels }
}

/**
 * Clears enclosed background-colored regions whose rim is mostly dark line art: the gap
 * between an arm and the body is a hole, a white sparkle inside a purple orb is art.
 * Works in place on RGBA data whose removed pixels are already transparent.
 */
export function clearBackgroundPockets(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  color: [number, number, number],
  tolerance: number,
  /** Decides whether a walled-in region is backdrop. Defaults to a size limit. */
  isBackdrop?: (cells: number[]) => boolean,
): number {
  const total = width * height
  const lab = createLabCache()
  const target = lab((color[0] << 16) | (color[1] << 8) | color[2])
  const opaque = (i: number) => data[i * 4 + 3] >= OPAQUE
  const isBackground = (i: number) =>
    opaque(i) && labDistance(lab(rgbKey(data, i * 4)), target) <= tolerance
  const seen = new Uint8Array(total)
  const inkCeiling = Math.min(POCKET_INK_CEILING, target[0] - POCKET_INK_CONTRAST)
  // Without the source to check against, a large region in the backdrop color is more
  // likely white cloth than a gap: only small ones are opened.
  let opaqueCells = 0
  for (let i = 0; i < total; i++) if (opaque(i)) opaqueCells++
  const maxCells = Math.max(POCKET_MAX_CELLS, opaqueCells * POCKET_MAX_SHARE)
  const accept = isBackdrop ?? ((cells: number[]) => cells.length <= maxCells)
  let cleared = 0
  for (let start = 0; start < total; start++) {
    if (seen[start] || !isBackground(start)) continue
    const group: number[] = []
    const rim = new Set<number>()
    const stack = [start]
    seen[start] = 1
    while (stack.length) {
      const cur = stack.pop()!
      group.push(cur)
      const x = cur % width
      const y = (cur - x) / width
      const visit = (n: number) => {
        if (!opaque(n)) return
        if (isBackground(n)) {
          if (!seen[n]) {
            seen[n] = 1
            stack.push(n)
          }
        } else {
          rim.add(n)
        }
      }
      if (x > 0) visit(cur - 1)
      if (x < width - 1) visit(cur + 1)
      if (y > 0) visit(cur - width)
      if (y < height - 1) visit(cur + width)
    }
    if (group.length < POCKET_MIN_SIZE || !rim.size) continue
    // The rim must be real line ink (dark in absolute terms), not just a darker fill.
    let inked = 0
    for (const n of rim) if (lab(rgbKey(data, n * 4))[0] <= inkCeiling) inked++
    if (inked / rim.size < POCKET_INK_SHARE) continue
    if (!accept(group)) continue
    for (const i of group) data.fill(0, i * 4, i * 4 + 4)
    cleared += group.length
  }
  return cleared
}
