import test from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzePixelArt,
  cleanSprite,
  refineLines,
  removeBackground,
  snap,
  snapFrames,
} from '../dist/index.js'

const CLEAR = [0, 0, 0, 0]
const INK = [20, 16, 24, 255]
const FILL = [220, 120, 60, 255]
const LIGHT = [250, 230, 200, 255]
const WHITE = [255, 255, 255, 255]

/** Builds an image from rows of characters using `legend`. */
function art(rows, legend) {
  const height = rows.length
  const width = rows[0].length
  const data = new Uint8ClampedArray(width * height * 4)
  rows.forEach((row, y) => [...row].forEach((ch, x) => data.set(legend[ch], (y * width + x) * 4)))
  return { data, width, height }
}

const LEGEND = { '.': CLEAR, '#': INK, o: FILL, '+': LIGHT, w: WHITE }

function toRows(image, legend = LEGEND) {
  const entries = Object.entries(legend)
  const rows = []
  for (let y = 0; y < image.height; y++) {
    let row = ''
    for (let x = 0; x < image.width; x++) {
      const o = (y * image.width + x) * 4
      const px = [...image.data.subarray(o, o + 4)]
      const match = entries.find(([, c]) => c.every((v, i) => v === px[i]))
      row += match ? match[0] : '?'
    }
    rows.push(row)
  }
  return rows
}

/** A filled blob with an outline, `thickness` px wide, inside a transparent margin. */
function outlinedBlob(size, thickness) {
  const rows = []
  for (let y = 0; y < size + 4; y++) {
    let row = ''
    for (let x = 0; x < size + 4; x++) {
      const inside = x >= 2 && y >= 2 && x < size + 2 && y < size + 2
      const depth = Math.min(x - 2, y - 2, size + 1 - x, size + 1 - y)
      row += !inside ? '.' : depth < thickness ? '#' : 'o'
    }
    rows.push(row)
  }
  return rows
}

test('refineLines: a clean 1-px outline is left exactly as it is', () => {
  const rows = outlinedBlob(14, 1)
  const result = refineLines(art(rows, LEGEND))
  assert.deepEqual(toRows(result), rows)
  assert.equal(result.stats.thickness, 1)
  assert.equal(result.stats.corners, 'square')
})

test('refineLines: a 2-px outline stays 2 px, and becomes 1 px only when asked', () => {
  const rows = outlinedBlob(14, 2)
  const kept = refineLines(art(rows, LEGEND))
  assert.equal(kept.stats.thickness, 2)
  assert.deepEqual(toRows(kept), rows)

  const thin = refineLines(art(rows, LEGEND), { thickness: 1 })
  // Row through the middle: transparent margin, one ink pixel, fill..., one ink pixel, margin.
  assert.equal(toRows(thin)[9], '..#oooooooooooo#..')
  assert.ok(thin.stats.pixelsThinned > 0)
  assert.equal(analyzePixelArt(thin).lineThickness, 1)
})

test('refineLines: a stretch where the line doubled up is evened out', () => {
  const rows = outlinedBlob(16, 1)
  // A second ink layer behind the top edge, 6 px long.
  rows[3] = rows[3].slice(0, 6) + '######' + rows[3].slice(12)
  const image = art(rows, LEGEND)
  const before = analyzePixelArt(image)
  const result = refineLines(image)
  assert.equal(result.stats.thickness, 1)
  assert.equal(toRows(result)[3], outlinedBlob(16, 1)[3])
  const after = analyzePixelArt(result)
  assert.equal(after.evenLines, 1)
  assert.ok(after.evenLines > before.evenLines)
  assert.ok(after.score > before.score)
})

test('refineLines: an outline 2 px thick is made 2 px where it thinned out', () => {
  const rows = outlinedBlob(16, 2)
  rows[3] = rows[3].slice(0, 7) + 'oooo' + rows[3].slice(11)
  const result = refineLines(art(rows, LEGEND))
  assert.equal(result.stats.thickness, 2)
  assert.deepEqual(toRows(result), outlinedBlob(16, 2))
})

test('refineLines: closes a break in the silhouette outline', () => {
  const rows = outlinedBlob(10, 1)
  rows[2] = rows[2].slice(0, 6) + 'o' + rows[2].slice(7)
  const image = art(rows, LEGEND)
  assert.ok(analyzePixelArt(image).outlineCoverage < 1)

  const result = refineLines(image)
  assert.equal(toRows(result)[2][6], '#')
  assert.equal(analyzePixelArt(result).outlineCoverage, 1)
})

test('refineLines: art without an outline does not get one', () => {
  const rows = ['........', '.oooooo.', '.o++++o.', '.o++++o.', '.oooooo.', '........']
  const result = refineLines(art(rows, LEGEND))
  assert.equal(result.stats.thickness, null)
  assert.deepEqual(toRows(result), rows)
})

test('refineLines: trims a fill halo that sits outside the line', () => {
  const rows = outlinedBlob(10, 1)
  rows[1] = rows[1].slice(0, 6) + 'o' + rows[1].slice(7)
  const result = refineLines(art(rows, LEGEND))
  assert.equal(toRows(result)[1][6], '.')
  assert.equal(result.stats.halosTrimmed, 1)
})

test('refineLines: removes ink stubs that stick out of the outline', () => {
  const rows = outlinedBlob(12, 1)
  // A 2-px spike above the top edge and a 1-px bump on the right edge.
  rows[0] = rows[0].slice(0, 8) + '#' + rows[0].slice(9)
  rows[1] = rows[1].slice(0, 8) + '#' + rows[1].slice(9)
  rows[7] = rows[7].slice(0, 14) + '#' + rows[7].slice(15)
  const image = art(rows, LEGEND)
  assert.equal(analyzePixelArt(image).strayInk, 3)
  const result = refineLines(image)
  assert.deepEqual(toRows(result), outlinedBlob(12, 1))
  assert.equal(result.stats.spursRemoved, 3)
})

test('refineLines: keeps small dark details such as eyes', () => {
  const rows = outlinedBlob(14, 1)
  for (const y of [7, 8]) rows[y] = rows[y].slice(0, 6) + '##' + rows[y].slice(8)
  const result = refineLines(art(rows, LEGEND))
  const out = toRows(result)
  assert.equal(out[7].slice(6, 8), '##')
  assert.equal(out[8].slice(6, 8), '##')
})

/** An outlined diamond: every outline step is a corner, drawn in the given style. */
function diamond(square) {
  const size = 15
  const mid = 7
  const rows = []
  for (let y = 0; y < size; y++) {
    let row = ''
    for (let x = 0; x < size; x++) {
      const d = Math.abs(x - mid) + Math.abs(y - mid)
      row += d > 6 ? '.' : d === 6 || (square && d === 5) ? '#' : 'o'
    }
    rows.push(row)
  }
  return rows
}

test('refineLines: keeps the corner style the art uses', () => {
  const stepped = refineLines(art(diamond(false), LEGEND))
  assert.equal(stepped.stats.corners, 'diagonal')
  assert.deepEqual(toRows(stepped), diamond(false))

  const squared = refineLines(art(diamond(true), LEGEND))
  assert.equal(squared.stats.corners, 'square')
  assert.deepEqual(toRows(squared), diamond(true))
})

test('refineLines: corners can be forced to one style', () => {
  const toSquare = refineLines(art(diamond(false), LEGEND), { corners: 'square' })
  assert.ok(toSquare.stats.cornersAdded > 0)
  assert.deepEqual(toRows(toSquare), diamond(true))
  assert.equal(analyzePixelArt(toSquare).mixedCorners, 0)

  const toDiagonal = refineLines(art(diamond(true), LEGEND), { corners: 'diagonal' })
  assert.ok(toDiagonal.stats.pixelsThinned + toDiagonal.stats.cornersRemoved > 0)
  assert.equal(analyzePixelArt(toDiagonal).cornerStyle, 'diagonal')
  assert.equal(analyzePixelArt(toDiagonal).mixedCorners, 0)
})

test('refineLines: diagonal corners apply to the outline, not to shapes inside the art', () => {
  // A diamond outline (diagonal style) with a square-cornered eye in the middle.
  const size = 23
  const mid = 11
  const rows = []
  for (let y = 0; y < size; y++) {
    let row = ''
    for (let x = 0; x < size; x++) {
      const d = Math.abs(x - mid) + Math.abs(y - mid)
      const eye = Math.abs(x - mid) <= 2 && Math.abs(y - mid) <= 2
      const pupil = Math.abs(x - mid) <= 1 && Math.abs(y - mid) <= 1
      row += d > 10 ? '.' : d === 10 ? '#' : eye && !pupil ? '#' : pupil ? 'w' : 'o'
    }
    rows.push(row)
  }
  const result = refineLines(art(rows, LEGEND))
  assert.equal(result.stats.corners, 'diagonal')
  assert.deepEqual(toRows(result), rows)
})

test('refineLines: removes floating specks, fills pinholes, keeps high-contrast highlights', () => {
  const rows = outlinedBlob(12, 1)
  rows[0] = '...o' + rows[0].slice(4)
  rows[8] = rows[8].slice(0, 8) + 'w' + rows[8].slice(9)
  rows[5] = rows[5].slice(0, 6) + '..' + rows[5].slice(8)
  const result = refineLines(art(rows, LEGEND))
  const out = toRows(result)
  assert.equal(out[0][3], '.')
  assert.equal(out[8][8], 'w')
  assert.equal(out[5].slice(6, 8), 'oo')
  assert.equal(result.stats.holesFilled, 2)
})

test('refineLines: leaves art without line work untouched', () => {
  const rows = ['........', '.oooooo.', '.o++++o.', '.o++++o.', '.oooooo.', '........']
  const image = art(rows, LEGEND)
  const result = refineLines(image)
  assert.equal(result.stats.inkThreshold, null)
  assert.deepEqual(toRows(result), rows)
})

test('removeBackground: clears the backdrop, outlined pockets, and keeps highlights', () => {
  const rows = [
    'wwwwwwwwwwwwwwww',
    'w##############w',
    'w#oooooooooooo#w',
    'w#oo++oooooooo#w',
    'w#oo+woooo####ow',
    'w#oooooooo#ww#ow',
    'w#oooooooo#ww#ow',
    'w#oooooooo####ow',
    'w#oooooooooooo#w',
    'w##############w',
    'wwwwwwwwwwwwwwww',
  ]
  const result = removeBackground(art(rows, LEGEND))
  const out = toRows(result)
  assert.deepEqual(result.background, [255, 255, 255])
  assert.equal(out[0], '................')
  assert.equal(out[5].slice(11, 13), '..', 'pocket walled in by ink is removed')
  assert.equal(out[4][5], 'w', 'white highlight inside fill is kept')
})

test('removeBackground: does nothing when the border is not a flat backdrop', () => {
  const rows = ['o+o+o+', '+o+o+o', 'o+o+o+', '+o+o+o']
  const result = removeBackground(art(rows, LEGEND))
  assert.equal(result.background, null)
  assert.deepEqual(toRows(result), rows)
})

test('removeBackground: leaves a textured scene alone even when its border is dark', () => {
  // Dark cracks run from the border between rocks: a fill would creep through all of them.
  const rows = []
  for (let y = 0; y < 24; y++) {
    let row = ''
    for (let x = 0; x < 24; x++) row += x % 3 === 0 || y % 3 === 0 ? '#' : 'o'
    rows.push(row)
  }
  const result = removeBackground(art(rows, LEGEND))
  assert.equal(result.background, null)
  assert.equal(result.removedPixels, 0)
})

/** A white canvas of `cells × cells` cells, `scale` px each, with rectangles painted in px. */
function paintSource(cells, scale, rects) {
  const size = cells * scale
  const data = new Uint8ClampedArray(size * size * 4).fill(255)
  for (const [x0, y0, x1, y1, color] of rects) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) data.set(color, (y * size + x) * 4)
    }
  }
  const cuts = Array.from({ length: cells + 1 }, (_, i) => i * scale)
  return { image: { data, width: size, height: size }, colCuts: cuts, rowCuts: cuts }
}

/** What a per-cell majority vote makes of a source. */
function majorityGrid(guide, scale) {
  const source = guide.image
  const cells = source.width / scale
  const data = new Uint8ClampedArray(cells * cells * 4)
  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const counts = new Map()
      for (let y = cy * scale; y < (cy + 1) * scale; y++) {
        for (let x = cx * scale; x < (cx + 1) * scale; x++) {
          const o = (y * source.width + x) * 4
          const key = source.data.subarray(o, o + 4).join(',')
          counts.set(key, (counts.get(key) ?? 0) + 1)
        }
      }
      const best = [...counts].sort((a, b) => b[1] - a[1])[0][0]
      data.set(best.split(',').map(Number), (cy * cells + cx) * 4)
    }
  }
  return { data, width: cells, height: cells }
}

test('cleanSprite: recovers an outline that straddles two cells in the source', () => {
  // 8-px cells. The outline is on the grid at the top and left, and sits half in one cell,
  // half in the next at the right and bottom: a majority vote loses it there.
  const source = paintSource(12, 8, [
    [16, 16, 74, 74, INK],
    [24, 24, 68, 68, FILL],
  ])
  const grid = majorityGrid(source, 8)
  const voted = toRows(removeBackground(grid))
  assert.equal(voted[5], '..#oooooo...', 'the vote drops the right edge')

  const result = cleanSprite(grid, { source })
  assert.deepEqual(result.background, [255, 255, 255])
  assert.equal(result.stats.thickness, 1)
  assert.equal(toRows(result)[5], '..#oooooo#..')
  // The far corner cell holds a ninth of ink: the line turns one cell early there.
  assert.equal(toRows(result)[8], '..#ooooo##..')
  assert.equal(toRows(result)[9], '..#######...')
  assert.equal(analyzePixelArt(result).outlineCoverage, 1)
})

test('cleanSprite: keeps the outline as thick as the source draws it', () => {
  const source = paintSource(14, 8, [
    [16, 16, 95, 95, INK],
    [32, 32, 79, 79, FILL],
  ])
  const result = cleanSprite(majorityGrid(source, 8), { source })
  assert.equal(result.stats.thickness, 2)
  assert.equal(toRows(result)[6], '..##oooooo##..')
  assert.equal(analyzePixelArt(result).lineThickness, 2)
})

test('cleanSprite: cuts the backdrop and draws nothing on art without an outline', () => {
  const source = paintSource(10, 8, [
    [16, 16, 63, 63, FILL],
    [24, 24, 55, 55, LIGHT],
  ])
  const result = cleanSprite(majorityGrid(source, 8), { source })
  assert.equal(result.stats.thickness, null)
  assert.equal(toRows(result)[0], '..........')
  assert.equal(toRows(result)[4], '..o++++o..')
})

test('cleanSprite: opens a gap that shows the backdrop, keeps white cloth', () => {
  const CLOTH = [246, 246, 249, 255]
  const source = paintSource(18, 8, [
    [16, 16, 127, 79, INK],
    [24, 24, 119, 71, FILL],
    // Two walled-in boxes: one shows the white backdrop, one is off-white cloth.
    [32, 32, 63, 63, INK],
    [40, 40, 55, 55, WHITE],
    [80, 32, 111, 63, INK],
    [88, 40, 103, 55, CLOTH],
  ])
  const result = cleanSprite(majorityGrid(source, 8), { source })
  const pixel = (x, y) => [...result.data.subarray((y * 18 + x) * 4, (y * 18 + x) * 4 + 4)]
  assert.equal(pixel(5, 5)[3], 0, 'the backdrop gap is transparent')
  assert.deepEqual(pixel(11, 5), CLOTH, 'the cloth is still there')
})

test('cleanSprite: works without the source, on the grid alone', () => {
  const rows = outlinedBlob(12, 1).map((row) => row.replaceAll('.', 'w'))
  rows[2] = rows[2].slice(0, 7) + 'o' + rows[2].slice(8)
  const result = cleanSprite(art(rows, LEGEND))
  assert.deepEqual(result.background, [255, 255, 255])
  assert.deepEqual(toRows(result), outlinedBlob(12, 1))
})

function scaledFrame(rows, scale) {
  const small = art(rows, LEGEND)
  const width = small.width * scale
  const height = small.height * scale
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (Math.floor(y / scale) * small.width + Math.floor(x / scale)) * 4
      data.set(small.data.subarray(s, s + 4), (y * width + x) * 4)
    }
  }
  return { data, width, height }
}

test('snapFrames: every frame shares the reference grid', () => {
  const a = outlinedBlob(12, 1)
  const b = a.map((row, y) => (y === 8 ? row.slice(0, 7) + '##' + row.slice(9) : row))
  const frames = [scaledFrame(a, 6), scaledFrame(b, 6), scaledFrame(a, 6)]
  const result = snapFrames(frames)

  assert.equal(result.width, 16)
  assert.equal(result.height, 16)
  assert.equal(result.frames.length, 3)
  const reference = snap(frames[0], { output: 'resized' })
  assert.deepEqual(result.frames[0], reference.data)
  assert.equal(toRows({ data: result.frames[1], width: 16, height: 16 })[8].slice(7, 9), '##')
  assert.deepEqual(result.frames[2], result.frames[0])
})

test('snapFrames: rejects frames of different sizes', () => {
  const a = scaledFrame(outlinedBlob(8, 1), 4)
  const b = scaledFrame(outlinedBlob(10, 1), 4)
  assert.throws(() => snapFrames([a, b]), /same size/)
})
