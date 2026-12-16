import type { ImageLike } from './index'
import { snap } from './snap'
import type { SnapOptions } from './snap'
import { resampleCells } from './snap-cells'
import { kmeansQuantize } from './snap-quantize'

export interface SnapFramesOptions extends SnapOptions {
  /** Frame whose grid is detected and shared by every frame. @default 0 */
  referenceFrame?: number
  /**
   * Keep a cell's previous color when its source pixels did not change between frames,
   * so static parts never flicker. @default true
   */
  stabilize?: boolean
}

export interface SnapFramesResult {
  /** One grid-level frame (one pixel per cell) per input frame, all `width × height`. */
  frames: Uint8ClampedArray[]
  width: number
  height: number
  detectedResolution: number
  /** Column boundaries in the input frames. */
  colCuts: number[]
  /** Row boundaries in the input frames. */
  rowCuts: number[]
  /** Whether the source was exact pixel art whose colors were kept as-is. */
  preservedSourceColors: boolean
}

/** Mean absolute RGBA difference per pixel below which a cell counts as unchanged. */
const STATIC_CELL_DIFFERENCE = 6

/**
 * Snaps an animation (GIF frames, video frames, a sliced sprite sheet) to one shared grid
 * and one shared palette, so the pixel art does not jitter or shimmer between frames.
 *
 * All frames must have the same size.
 *
 * @example
 * ```ts
 * const { frames, width, height } = snapFrames(gifFrames, { colorVariety: 32 })
 * ```
 */
export function snapFrames(input: ImageLike[], options: SnapFramesOptions = {}): SnapFramesResult {
  if (!input.length) throw new Error('snapFrames: no frames')
  const { width, height } = input[0]
  for (const frame of input) {
    if (frame.width !== width || frame.height !== height) {
      throw new Error('snapFrames: all frames must have the same size')
    }
  }

  const reference = input[Math.min(Math.max(0, options.referenceFrame ?? 0), input.length - 1)]
  const detected = snap(reference, { ...options, output: 'resized' })
  const colCuts = detected.sourceColCuts
  const rowCuts = detected.sourceRowCuts
  const cols = colCuts.length - 1
  const rows = rowCuts.length - 1
  const pixelCount = width * height

  // One quantization over every frame: identical source colors map to identical palette colors.
  let sources: Uint8ClampedArray[]
  if (detected.preservedSourceColors) {
    sources = input.map((frame) => frame.data)
  } else {
    const all = new Uint8ClampedArray(pixelCount * 4 * input.length)
    input.forEach((frame, f) => all.set(frame.data, f * pixelCount * 4))
    const quantized = kmeansQuantize(all, pixelCount * input.length, options.colorVariety ?? 32)
    sources = input.map((_, f) => quantized.subarray(f * pixelCount * 4, (f + 1) * pixelCount * 4))
  }

  const frames = sources.map((source) => resampleCells(source, width, colCuts, rowCuts))

  if (options.stabilize ?? true) {
    for (let f = 1; f < frames.length; f++) {
      const prevSource = input[f - 1].data
      const source = input[f].data
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const cell = (row * cols + col) * 4
          const current = frames[f]
          const previous = frames[f - 1]
          if (
            current[cell] === previous[cell] &&
            current[cell + 1] === previous[cell + 1] &&
            current[cell + 2] === previous[cell + 2] &&
            current[cell + 3] === previous[cell + 3]
          ) {
            continue
          }
          let diff = 0
          let count = 0
          for (let y = rowCuts[row]; y < rowCuts[row + 1]; y++) {
            for (let x = colCuts[col]; x < colCuts[col + 1]; x++) {
              const o = (y * width + x) * 4
              diff +=
                Math.abs(source[o] - prevSource[o]) +
                Math.abs(source[o + 1] - prevSource[o + 1]) +
                Math.abs(source[o + 2] - prevSource[o + 2]) +
                Math.abs(source[o + 3] - prevSource[o + 3])
              count++
            }
          }
          if (count && diff / count < STATIC_CELL_DIFFERENCE) {
            current.set(previous.subarray(cell, cell + 4), cell)
          }
        }
      }
    }
  }

  return {
    frames,
    width: cols,
    height: rows,
    detectedResolution: detected.detectedResolution,
    colCuts,
    rowCuts,
    preservedSourceColors: detected.preservedSourceColors,
  }
}
