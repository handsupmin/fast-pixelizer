/** Small OKLab helpers shared by the grid-level tools (lines, analysis, frames). */

const srgbToLinear = (c: number) => {
  const v = c / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}

export type Lab = [number, number, number]

export function rgbToOklab(r: number, g: number, b: number): Lab {
  const lr = srgbToLinear(r)
  const lg = srgbToLinear(g)
  const lb = srgbToLinear(b)
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

export const labDistance = (a: Lab, b: Lab) =>
  Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)

/** Packs an RGB triple into one integer key (alpha is handled separately). */
export const rgbKey = (data: Uint8ClampedArray, offset: number) =>
  (data[offset] << 16) | (data[offset + 1] << 8) | data[offset + 2]

/** Memoized RGB-key → OKLab lookup; grid images have few distinct colors. */
export function createLabCache() {
  const cache = new Map<number, Lab>()
  return (key: number): Lab => {
    let lab = cache.get(key)
    if (!lab) {
      lab = rgbToOklab((key >> 16) & 0xff, (key >> 8) & 0xff, key & 0xff)
      cache.set(key, lab)
    }
    return lab
  }
}
