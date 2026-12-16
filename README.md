# fast-pixelizer

Fast, zero-dependency image pixelation library. Works in **browser** and **Node.js**.

[![npm](https://img.shields.io/npm/v/fast-pixelizer)](https://www.npmjs.com/package/fast-pixelizer)
[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)
[![bundle size](https://img.shields.io/bundlephobia/minzip/fast-pixelizer)](https://bundlephobia.com/package/fast-pixelizer)

---

## Snap Mode — Turn Fake Pixel Art into Real Pixel Art

Most pixel art you find online is **broken** — scaled up with blurry interpolation, anti-aliased edges, and misaligned grids. `snap()` automatically detects the original pixel grid and rebuilds it with perfectly uniform cells.

As of `1.2.0`, repeated `snap()` runs stay stable on already-clean images and square canvases no longer drift into mismatched X/Y grids.

As of `1.3.1`, high-resolution generated images are also evaluated against model and demo fixtures so the detector avoids snapping to tiny texture noise while keeping already-uniform snap outputs idempotent.

As of `1.3.2`, the quality loop also includes generated synthetic fixtures with known ground-truth grids, including blurred scaling, sparse same-color regions, rectangular grids, and transparent sprites.

As of `1.3.3`, the synthetic coverage also includes JPEG compression, non-integer scaling, and non-square scaled pixels, so a square source grid stretched with different X/Y scale factors can still be recovered.

As of `1.3.4`, the detector also recovers exact square pixelate outputs whose original-size render uses uneven `5px/6px` cell widths, fixing package-generated `64×64` examples that previously snapped to `39×39` or `66×66`.

As of `1.3.5`, the eval criteria additionally track boundary phase alignment, alpha preservation, RGB palette budget, low-palette retention, output coverage, and transparent padding. The detector now prefers a high-confidence uniform grid over a coarser transition grid when large transparent margins would otherwise dominate square sprites.

As of `1.3.6`, the uniform-cell detector also counts visible runs per sampled line, so partially cropped edge cells no longer make exact scaled pixel art under-count the source grid.

As of `1.3.7`, internal 1px editor grid gutters are treated as separators instead of cells, so grid-overlay screenshots can recover the underlying pixel grid.

Recent regression examples:

| Input                  | Previous           | `1.2.0`   |
| ---------------------- | ------------------ | --------- |
| `1.gemini.png`         | `201x201`          | `200x200` |
| `2.well-converted.png` | `65x69` on re-snap | `201x201` |
| `3.gpt.png`            | `148x150`          | `148x148` |
| `4.gpt.png`            | `98x179`           | `97x97`   |

|          Before (blurry, misaligned)          |           After (clean, uniform)            |                 After + Grid overlay                 |
| :-------------------------------------------: | :-----------------------------------------: | :--------------------------------------------------: |
| ![before](./examples/example-snap-before.png) | ![after](./examples/example-snap-after.png) | ![grid](./examples/example-snap-after-with-grid.png) |

**How it works:**

1. **K-means++ color quantization** — reduces noise to make grid edges detectable
2. **Edge profile analysis** — scans horizontal & vertical color boundaries
3. **Periodicity detection** — recovers the repeating cell size even when visible boundaries are sparse
4. **High-resolution plausibility guard** — avoids treating 1–2px generated texture as the real grid
5. **Uniform-cell detection** — preserves already-snapped square-cell outputs on repeated runs
6. **Gated peak recovery** — recovers blurred scaled pixel art only when the current grid is clearly under-detected
7. **Exact transition recovery** — recovers clean square pixelate outputs with uneven original-size cell widths
8. **Transparent-padding arbitration** — keeps high-confidence uniform grids when transparent margins create stronger coarse transitions
9. **Edge-crop run counting** — preserves visible source-grid counts when edge cells are partially cropped
10. **Editor-gutter filtering** — ignores internal 1px grid separators when counting source cells
11. **Lattice regularization** — rebuilds a globally uniform grid instead of letting local cut drift accumulate
12. **Majority-vote resampling** — picks the dominant color per cell
13. **Uniform re-rendering** — every cell gets the exact same pixel size

No manual resolution input needed. The grid is auto-detected.

**Input quality note**

`snap()` works best when the source image really came from a low-resolution square grid that was later scaled up.

ChatGPT-generated "pixel art" often bakes the inconsistency into the source image itself: some cells are already wider, taller, softer, or slightly off-axis before `snap()` ever sees them. In those cases `snap()` can regularize the output and force it back onto a square lattice, but it cannot perfectly recover information that was never on a clean grid to begin with, so quality is not guaranteed.

If you are generating new source images specifically for `snap()`, prefer Nano Banana or any workflow that preserves a true square low-res lattice from the start.

### Snap quality eval

Run the model/demo/synthetic quality loop with:

```bash
npm run eval:snap-quality
```

The eval writes `summary.json`, `summary.md`, snapped images, and resized grid images under `.tmp/snap-quality-eval/`.

For release candidates, compare visual output against a published baseline before changing snap behavior:

```bash
npm run compare:examples -- --before 1.3.6 --after local
```

The comparison uses the same default model/demo image sets as the quality eval and writes `summary.json`, `index.html`, `contact-sheet.png`, and per-image before/after/diff PNGs under `.tmp/example-version-compare/`. It skips generated `clean`/`detail` pixelate examples by default; pass `--include-pixelate-examples` only when those outputs are relevant. Use this as the visual gate for checking whether candidate changes preserve natural line extraction on existing examples instead of silently trading one artifact for another.

Current criteria include:

| Criterion            | What it catches                                                |
| -------------------- | -------------------------------------------------------------- |
| Aspect preservation  | Crops or grids whose cell aspect drifts from the target ratio  |
| Ground truth         | Synthetic fixtures whose known grid is missed                  |
| Micro-grid snap      | Detectors that lock onto generated texture instead of cells    |
| Macro-grid snap      | Detectors that under-detect a large same-color block as a cell |
| Idempotence          | `snap(snap(image))` changing the detected grid                 |
| Visual idempotence   | `snap(snap(image))` changing snapped colors or edge pixels     |
| Determinism          | Two snaps of the same source disagreeing on grid size          |
| Visual determinism   | Two snaps of the same source producing different pixels        |
| Output purity        | Snapped output cells that are not single-color or square       |
| Output coverage      | Original-size snap output shrinking too far from input size    |
| Transparent padding  | Large transparent sprite margins causing coarse grid selection |
| Partial edge crop    | Cropped edge cells causing the visible source grid to shrink   |
| Editor grid gutters  | Thin internal grid overlay lines being counted as cells        |
| Palette budget       | Snapped RGB colors exceeding the requested color variety       |
| Palette retention    | Limited-palette inputs losing too many original RGB colors     |
| Boundary evidence    | Weak inferred boundaries compared with average image gradients |
| Axis boundary floor  | One weak axis being hidden by a strong average boundary score  |
| Phase alignment      | Inferred boundaries shifted away from nearby gradient peaks    |
| Axis phase floor     | One phase-misaligned axis being hidden by the other axis       |
| Cell color dominance | Inferred cells whose majority color is too ambiguous           |
| Source disorder      | Images whose inferred cells are internally noisy or painterly  |
| Preservation         | Excessive average or p95 error against the original image      |
| Alpha preservation   | Excessive average or p95 alpha error against the source        |
| Contrast             | Snapped output drifting too far from source contrast           |
| Line strength        | Snapped output over-softening or over-sharpening visible edges |

The June 2026 model/demo fixture run improved from `5 fail / 5 pass / 6 review` with total repeat gap `273` to `0 fail / 11 pass / 5 review` with repeat gap `0`.

The expanded model/demo/synthetic run improved from `2 fail / 13 pass / 6 review`, expected-grid gap `78`, and repeat gap `54` to `0 fail / 15 pass / 6 review`, expected-grid gap `0`, and repeat gap `0`.

The `1.3.3` fixture expansion keeps the same hard failures at `0` across `24` fixtures: `0 fail / 17 pass / 7 review`, expected-grid gap `0`, and repeat gap `0`. A newly covered non-square scale case, a `40x40` source stretched to `320x240`, changed from `5x4` in `1.3.2` to the expected `40x40`.

The `1.3.5` transparent-padding run keeps hard failures at `0` across `27` images: `0 fail / 22 pass / 5 review`, expected-grid gap `0`, and repeat gap `0`. A `32x32` sprite with an 8-cell transparent border changed from `4x4` to the expected `32x32`.

The `1.3.6` partial-edge-crop run keeps hard failures at `0` across `28` images: `0 fail / 22 pass / 6 review`, expected-grid gap `0`, and repeat gap `0`. A `48x32` source cropped seven scaled pixels from every edge changed from `46x30` to the expected `48x32`.

The `1.3.7` editor-gutter run keeps hard failures at `0` across `29` images: `0 fail / 22 pass / 7 review`, expected-grid gap `0`, and repeat gap `0`. A `48x32` source with 1px internal editor gutters changed from `57x39` to the expected `48x32`.

```ts
import { snap } from 'fast-pixelizer'

const result = snap(imageData)
// → { data, width, height, detectedResolution, colCuts, rowCuts }
```

---

### Sprites that sit off the grid

A sprite rarely starts exactly at the image corner: it is cropped, padded, or drawn somewhere on a white canvas. A grid counted from the corner then cuts through the middle of its pixels. For images with a flat or transparent backdrop, `snap()` reads the pixel size off the art and moves the grid lines onto the edges between its pixels, so the sprite comes out pixel for pixel wherever it sits. No option to set; scenes and already-aligned pixel art are left as they are.

## Clean Sprites — The Outline the Art Drew

Snapping fixes the grid, but AI line art does not sit on the grid. Where a line falls half in one cell and half in the next, a per-cell vote loses it in both (the outline breaks) or wins it in both (the outline doubles), and backdrop that shows through leaves light specks. `cleanSprite()` goes back to the source image and puts the outline where the art drew it:

| Before (`snap` + `removeBackground`)                          | After `cleanSprite()`                                        |
| ------------------------------------------------------------- | ------------------------------------------------------------ |
| <img src="./examples/example-lines-before.png" width="360" /> | <img src="./examples/example-lines-after.png" width="360" /> |

- **The thickness the art uses** — measured from the source: a 1 px outline stays 1 px, a 3 px outline stays 3 px, and art without an outline does not get one
- **Closed, even lines** — breaks are closed from the source, doubled layers and stubs sticking out of the line are removed
- **One corner style** — square (L-shaped) or diagonal ("pixel-perfect") corners, whichever the art uses
- **A clean cut** — flat backdrop removed with hard alpha, gaps walled in by line art opened, backdrop specks gone; highlights inside the art stay
- **Despeckle** — stray single pixels blend in; high-contrast eye shines and sparkles stay

Dark areas that are dark by design (hair, boots, pupils) are left alone.

```ts
import { snap, cleanSprite, analyzePixelArt } from 'fast-pixelizer'

const grid = snap(image, { output: 'resized' }) // one pixel per cell
const sprite = cleanSprite(grid, {
  source: { image, colCuts: grid.sourceColCuts, rowCuts: grid.sourceRowCuts },
})

sprite.stats.thickness // 1: what the source draws
analyzePixelArt(sprite).score // 80.4 (57.5 for the plain snap above)
```

Without `source` it works from the grid alone (`refineLines()` is that part on its own), which is less exact but needs nothing else.

## Animations — GIFs and Video Frames Without Jitter

Snapping each frame on its own makes the grid and palette drift, so the animation shimmers. `snapFrames()` detects the grid once, quantizes every frame with one shared palette, and keeps a cell's color when its source pixels did not change.

```ts
import { snapFrames, cleanSprite } from 'fast-pixelizer'

const { frames, width, height, colCuts, rowCuts } = snapFrames(gifFrames, { colorVariety: 32 })
const clean = frames.map((data, i) =>
  cleanSprite({ data, width, height }, { source: { image: gifFrames[i], colCuts, rowCuts } }),
)
```

To keep every frame consistent, pass frame 0's `background`, `tolerance`, `stats.inkThreshold`, `stats.thickness` and `stats.corners` as options for the other frames.

## Pixelate Mode — Generate Pixel Art from Any Image

|           |             Original             |                   `clean`                    |                    `detail`                    |
| :-------: | :------------------------------: | :------------------------------------------: | :--------------------------------------------: |
| **32×32** | ![original](./docs/original.png) | ![clean-32](./examples/example-32-clean.png) | ![detail-32](./examples/example-32-detail.png) |
| **64×64** | ![original](./docs/original.png) | ![clean-64](./examples/example-64-clean.png) | ![detail-64](./examples/example-64-detail.png) |

**`clean`** — picks the most frequent color in each cell. Sharp, graphic pixel art look.

**`detail`** — averages all colors in each cell. Smoother gradients, more texture.

```ts
import { pixelate } from 'fast-pixelizer'

const result = pixelate(imageData, { resolution: 32 })
```

---

## Install

```bash
npm install fast-pixelizer
```

---

## Usage

The input accepts a browser `ImageData`, a `node-canvas` image data object, or any plain `{ data: Uint8ClampedArray, width: number, height: number }`.

### Browser

```ts
import { pixelate, snap } from 'fast-pixelizer'

const canvas = document.querySelector('canvas')
const ctx = canvas.getContext('2d')
ctx.drawImage(myImage, 0, 0)

const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)

// Generate pixel art
const result = pixelate(imageData, { resolution: 32 })

// Or repair existing pixel art
const repaired = snap(imageData)

// Draw back
const out = new ImageData(result.data, result.width, result.height)
ctx.putImageData(out, 0, 0)
```

### Node.js (with [sharp](https://sharp.pixelplumbing.com))

```ts
import sharp from 'sharp'
import { pixelate, snap } from 'fast-pixelizer'

const { data, info } = await sharp('./photo.png')
  .ensureAlpha()
  .raw()
  .toBuffer({ resolveWithObject: true })

const input = {
  data: new Uint8ClampedArray(data.buffer),
  width: info.width,
  height: info.height,
}

// Generate pixel art
const result = pixelate(input, { resolution: 32 })

// Or repair existing pixel art
const repaired = snap(input, { colorVariety: 64 })

await sharp(Buffer.from(result.data), {
  raw: { width: result.width, height: result.height, channels: 4 },
})
  .png()
  .toFile('./output.png')
```

---

## API

### `snap(input, options?): SnapResult`

Detects the pixel grid in existing pixel art and re-snaps it to a clean, uniform grid.

#### `options: SnapOptions`

| Option         | Type                      | Default      | Description                                                              |
| -------------- | ------------------------- | ------------ | ------------------------------------------------------------------------ |
| `colorVariety` | `number`                  | `32`         | K-means color count. Higher = more detail, slower detection.             |
| `output`       | `'original' \| 'resized'` | `'original'` | `'original'` = uniform grid at ~original size. `'resized'` = grid-sized. |

#### `SnapResult`

```ts
interface SnapResult {
  data: Uint8ClampedArray
  width: number
  height: number
  detectedResolution: number // auto-detected grid size
  colCuts: number[] // column boundaries (for grid overlay)
  rowCuts: number[] // row boundaries (for grid overlay)
}
```

---

### `cleanSprite(input, options?): CleanSpriteResult`

From a snapped grid to a finished sprite: cuts a flat backdrop, then makes the outline what the art drew. Takes every `refineLines()` option, plus:

| Option       | Type                           | Default  | Description                                                                                               |
| ------------ | ------------------------------ | -------- | --------------------------------------------------------------------------------------------------------- |
| `source`     | `{ image, colCuts, rowCuts }`  | none     | The image the grid was sampled from, with the cuts `snap()` returns as `sourceColCuts` / `sourceRowCuts`. |
| `background` | `'auto' \| [r, g, b] \| false` | `'auto'` | Backdrop to cut when the image has no transparency yet. `'auto'` detects a flat one; `false` leaves it.   |
| `tolerance`  | `number`                       | auto     | OKLab distance (0–1) that still counts as backdrop.                                                       |

Returns `{ data, width, height, background, tolerance, stats }`. `stats` is the `refineLines()` stats plus `backgroundRemoved` and `cellsCorrected` (cells fixed from the source).

---

### `refineLines(input, options?): RefineLinesResult`

Cleans the line work of grid-level pixel art (e.g. `snap(..., { output: 'resized' })`) without the source image.

| Option         | Type                                        | Default  | Description                                                                                    |
| -------------- | ------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `thickness`    | `'auto' \| number \| false`                 | `'auto'` | Outline thickness in px. `'auto'` keeps what the art has; `false` leaves it alone.             |
| `corners`      | `'auto' \| 'square' \| 'diagonal' \| false` | `'auto'` | Keep the L-shaped corner pixel (`square`) or remove it (`diagonal`). `'auto'` follows the art. |
| `closeGaps`    | `boolean`                                   | `true`   | Close outline breaks along the silhouette (outlined art only).                                 |
| `pruneSpurs`   | `boolean`                                   | `true`   | Remove short ink stubs that stick out of the outline.                                          |
| `despeckle`    | `boolean`                                   | `true`   | Blend isolated noise pixels and tiny holes into their surroundings.                            |
| `inkThreshold` | `number`                                    | auto     | OKLab lightness (0–1) at or below which a pixel counts as ink.                                 |

Returns `{ data, width, height, stats }`. `stats` has the `thickness` and `corners` that were applied (`null` when the art has no outline, in which case none is drawn), every fix count (`gapsClosed`, `halosTrimmed`, `pixelsThinned`, `spursRemoved`, `cornersAdded`, `cornersRemoved`, `holesFilled`, `specksRemoved`) and the `inkThreshold` used.

---

### `removeBackground(input, options?): RemoveBackgroundResult`

Removes a flat backdrop with a hard alpha cutoff. The color and tolerance are detected from the image border when omitted; nothing is removed when the border is not a flat color.

| Option       | Type        | Default | Description                                                |
| ------------ | ----------- | ------- | ---------------------------------------------------------- |
| `color`      | `[r, g, b]` | auto    | Background color.                                          |
| `tolerance`  | `number`    | auto    | OKLab distance (0–1) that still counts as background.      |
| `contiguous` | `boolean`   | `true`  | Only remove background connected to the border.            |
| `pockets`    | `boolean`   | `true`  | Also clear enclosed background walled in by dark line art. |

Returns `{ data, width, height, background, tolerance, removedPixels }`.

---

### `analyzePixelArt(input): PixelArtReport`

Scores grid-level pixel art from 0 to 100 and reports `colors`, `orphanPixels`, `outlineCoverage` (share of the silhouette drawn in line ink), `lineThickness` (px, `null` without an outline), `evenLines` (share of the outline that is exactly that thick), `strayInk` (ink in stubs sticking out of the line), `cornerStyle` and `mixedCorners` (outline steps that do not follow it).

---

### `snapFrames(frames, options?): SnapFramesResult`

Snaps same-sized animation frames to one shared grid and palette. Accepts every `snap()` option plus `referenceFrame` (default `0`) and `stabilize` (default `true`). Returns grid-level `frames`, the grid `width`/`height`, and `colCuts`/`rowCuts` in input coordinates.

`SnapResult` now also includes `sourceColCuts` / `sourceRowCuts`: the cell boundaries in the input image each output cell was sampled from.

---

### `pixelate(input, options): PixelateResult`

#### `input: ImageLike`

```ts
interface ImageLike {
  data: Uint8ClampedArray
  width: number
  height: number
}
```

Compatible with the browser's built-in `ImageData`, `node-canvas`, and raw pixel buffers.

#### `options: PixelateOptions`

| Option       | Type                       | Default      | Description                                                                            |
| ------------ | -------------------------- | ------------ | -------------------------------------------------------------------------------------- |
| `resolution` | `number \| { cols, rows }` | **required** | Grid size. `32` keeps legacy 32×32 output. `{ cols, rows }` enables rectangular grids. |
| `mode`       | `'clean' \| 'detail'`      | `'clean'`    | `'clean'` = most-frequent color per cell. `'detail'` = average color per cell.         |
| `output`     | `'original' \| 'resized'`  | `'original'` | `'original'` = same dimensions as input. `'resized'` = output is grid-sized.           |

#### `PixelateResult`

```ts
interface PixelateResult {
  data: Uint8ClampedArray
  width: number
  height: number
}
```

For non-square crops, use `fitResolutionToAspect(input, n)` to turn a single scalar into a rectangular grid while keeping square cells:

```ts
const grid = fitResolutionToAspect(imageData, 64)
// 5:2 image → { cols: 160, rows: 64 }

const result = pixelate(imageData, {
  resolution: grid,
  output: 'resized',
})
```

---

## Examples

```ts
// Snap: auto-detect grid and repair
snap(img)
snap(img, { colorVariety: 64, output: 'resized' })

// Pixelate: generate pixel art
pixelate(img, { resolution: 32 })
pixelate(img, { resolution: { cols: 80, rows: 32 } })
pixelate(img, { resolution: 64, mode: 'detail', output: 'resized' })
```

### Try it locally

Clone the repo and run the library against the sample image to see the output yourself:

```bash
git clone https://github.com/handsupmin/fast-pixelizer.git
cd fast-pixelizer
npm install
npm run examples
```

Output images will be written to `examples/`. Replace `docs/original.png` with any image to try your own.

---

## Performance

| Function   | Resolution | Image size | Time   |
| ---------- | ---------- | ---------- | ------ |
| `pixelate` | 32         | 512×512    | ~1ms   |
| `pixelate` | 128        | 512×512    | ~3ms   |
| `pixelate` | 256        | 1024×1024  | ~12ms  |
| `snap`     | auto       | 512×512    | ~50ms  |
| `snap`     | auto       | 1024×1024  | ~150ms |

- **`pixelate`**: pre-allocated `Uint16Array(32768)` bucket table — no `Map`, no per-call heap allocations.
- **`snap`**: K-means++ quantization + periodicity-guided grid recovery. Heavier than pixelate but still fast enough for real-time use.
- Cell boundaries use `Math.round` to eliminate pixel gaps and overlaps between adjacent cells.
- Both functions iterate in row-major order for CPU cache locality.
- Zero runtime dependencies.

---

## Web Worker (browser)

For large images, run inside a Worker to keep the main thread unblocked:

```ts
// pixelate.worker.ts
import { pixelate, snap } from 'fast-pixelizer'

self.onmessage = (e) => {
  const { input, options, mode } = e.data
  const result = mode === 'snap' ? snap(input, options) : pixelate(input, options)
  self.postMessage(result, [result.data.buffer]) // transfer buffer, no copy
}
```

```ts
// main thread
const worker = new Worker(new URL('./pixelate.worker.ts', import.meta.url), { type: 'module' })
worker.postMessage({ input, options, mode: 'snap' }, [input.data.buffer])
worker.onmessage = (e) => console.log(e.data) // SnapResult or PixelateResult
```

---

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## License

[MIT](./LICENSE)
