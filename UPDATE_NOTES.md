# Update Notes

## Unreleased

## 1.4.0

- Added `cleanSprite()`: from a snapped grid to a finished sprite in one call. Given the source image, it measures the outline the art drew (thickness in cells, where the ink sits in each cell, corner style) and puts it back: lines that straddle two cells are recovered instead of broken or doubled, backdrop that shows through is cut, and thin parts keep their fill.
- `cleanSprite()` with a source also tells white cloth from a walled-in gap by whether it matches the backdrop exactly, recovers outlines thinner than a cell that split across two cells, and puts back small highlights (eye shines) the grid lost entirely.
- Added `refineLines()` for grid-level pixel art without the source: an even outline at the art's own thickness (`thickness: 'auto' | number | false`), one corner style (`corners: 'auto' | 'square' | 'diagonal' | false`), closed gaps, pruned stubs, filled pinholes, blended single-pixel noise. Art without an outline does not get one. Small dark details such as pupils are protected.
- Added `analyzePixelArt()` with a 0–100 score plus orphan pixels, outline coverage, line thickness, even-line share, stray ink and mixed corners.
- Added `removeBackground()` with border-detected color and tolerance, hard alpha, and removal of enclosed background pockets walled in by line art. Auto-detection backs off on textured scenes, where a fill would creep through the dark cracks between rocks, and leaves light areas that are not walled in by line ink (armor highlights).
- Added `snapFrames()` to snap GIF/video frames to one shared grid and palette, with temporal stabilization for unchanged cells.
- `snap()` now fits its grid to a sprite on a flat or transparent backdrop instead of counting cells from the image corner: the pixel size is read from the art (the most common distance between color changes) when the periodic estimate is implausible, and the grid lines are then shifted and scaled, with one scale for both axes, onto the edges between the art's pixels. A sprite cropped or placed anywhere in the image comes out pixel for pixel, and chunky sprites that were scaled up after they were drawn get their real pixel size instead of the 2-px period of the upscale. Scenes, and pixel art whose grid already sits on its edges, are unchanged.
- Fixed `snap()` returning cell data one column wider than its reported width on square images whose columns and rows came out with different phase-aligned counts, which sheared the whole result.
- `SnapResult` now includes `sourceColCuts` and `sourceRowCuts` in input coordinates.

## 1.3.7

- Improved `snap()` on pixel art screenshots with internal 1px editor grid gutters by counting only cell-like runs.
- Added an editor-grid-gutter synthetic fixture with a known `48x32` grid.

## 1.3.6

- Improved `snap()` on exact scaled pixel art whose edge cells were partially cropped by using visible run counts to preserve the source grid.
- Added a partial-edge-crop synthetic fixture with a known `48x32` grid.

## 1.3.5

- Improved `snap()` on square sprites with wide transparent padding by preferring a high-confidence uniform-cell grid over a coarser exact-transition candidate.
- Added a transparent-border synthetic fixture with a known `32x32` grid.
- Expanded snap quality eval with low-palette retention metrics and an 8-color indexed synthetic fixture.
- Expanded snap quality eval with output-coverage metrics for original-size snap results.

## 1.3.4

- Expanded snap quality eval with phase-alignment, alpha-preservation, and RGB palette-budget criteria.
- Added a semi-transparent synthetic fixture with a known `48x32` grid.
- Added known-grid expectations for package-generated `32x32` and `64x64` demo pixelate examples.
- Improved `snap()` on exact square pixelate outputs by detecting raw transition grids before falling back to noisier profile estimates.

## 1.3.3

- Expanded `npm run eval:snap-quality` with synthetic fixtures for JPEG compression, non-integer scaling, and non-square scaled pixels.
- Improved uniform-cell detection so exact run-length grids can use independent horizontal and vertical scale factors.
- Fixed non-square scaled pixel art such as a `40x40` source stretched to `320x240`, which previously detected as `5x4` and now recovers `40x40`.
- Updated the aspect metric to compare known-grid synthetic fixtures against their expected grid aspect instead of the stretched source aspect.
- Added regression coverage for non-square scaled pixel art.

## 1.3.2

- Expanded `npm run eval:snap-quality` with synthetic fixtures that have known ground-truth grids.
- Added quality criteria for synthetic ground-truth miss, macro-grid under-detection, deterministic grid output, second-pass stability, output cell purity, p95 preservation loss, and contrast drift.
- Improved `snap()` for blurred scaled pixel art by using a gated peak-spacing recovery path only when the current grid is clearly under-detected.
- Improved uniform-cell detection for sparse same-color pixel art by selecting the shared run-length unit instead of large same-color regions.
- Added regression tests for blurred scaled grid recovery and sparse same-color repeat stability.

## 1.3.1

- Added `npm run eval:snap-quality` for model and demo fixture evaluation.
- Added objective snap quality criteria for aspect preservation, micro-grid detection, idempotence, boundary evidence, source disorder, and preservation MAE.
- Improved `snap()` on high-resolution generated images by preventing texture-level grid detection and clamping implausibly dense final grids.
- Added a uniform-cell repeat-snap fast path so already-snapped outputs keep their grid on repeated runs.
- Added regression coverage for repeat stability on demo snap outputs.
- Split snap internals into smaller modules for quantization, edge profiles, uniform-grid detection, and cell resampling.

## 1.3.0

- Added rectangular `pixelate()` grids via `resolution: { cols, rows }`.
- Added `fitResolutionToAspect(input, n)` for scalar-to-rectangular grids that keep square cells on non-square images.

## 1.2.0

- Stabilized repeated `snap()` on already-clean images.
- Regularized square-canvas snap output so X/Y grid counts no longer drift apart.
- Added snap regression tests and the first snap autoresearch report.
