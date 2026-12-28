import test from "node:test"
import assert from "node:assert/strict"
import { decodeEanFromCanvas } from "../src/lib/ean-decoder.mjs"
import { createBarcodeScanner } from "../src/lib/barcode-scanner.mjs"

// Render at 8x resolution, blur, then sample at a slight slant under a
// brightness gradient. These are synthetic decoder tests, not phone timings.
function sample(i, unit, blur, gradient, height = 48, bad = false, short = false, dim = false) {
  const left = ["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"]
  const parity = ["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"]
  const invert = s => Array.from(s, v => v === "1" ? "0" : "1").join("")
  const base = String(dim ? 450000000000 + (i * 73549813) % 9999999999 : 490000000000 + (i * 104729317) % 9999999999)
  const check = (10 - Array.from(base).reduce((sum, v, p) => sum + Number(v) * (p % 2 ? 3 : 1), 0) % 10) % 10
  const code = short ? "55123457" : base + ((check + Number(bad)) % 10)
  const mask = parity[Number(code[0])]
  const bars = short ? "101" + Array.from(code.slice(0,4), v => left[v]).join("") + "01010"
    + Array.from(code.slice(4), v => invert(left[v])).join("") + "101"
    : "101" + Array.from(code.slice(1,7), (v, p) => mask[p] === "L" ? left[v] : Array.from(invert(left[v])).reverse().join("")).join("")
    + "01010" + Array.from(code.slice(7), v => invert(left[v])).join("") + "101"

  const width = 480
  const data = new Uint8ClampedArray(width * height * 4)
  const scale = 8
  const sigma = Math.max(.1, blur) * scale
  const radius = Math.ceil(sigma * 3)
  const weights = Array.from({length: radius * 2 + 1}, (_, n) => Math.exp(-.5 * ((n - radius) / sigma) ** 2))
  const sum = weights.reduce((a, b) => a + b)
  const line = new Float32Array((width + 8) * scale)
  for (let x = 0; x < line.length; x++) {
    let ink = 0
    for (let j = 0; j < weights.length; j++) {
      const index = Math.floor(((x + j - radius) / scale - 38) / unit)
      if (bars[index] === "1") ink += weights[j]
    }
    line[x] = ink / sum
  }
  for (let y = 0; y < height; y++) {
    const row = y - (height >> 1)
    const offset = Math.round((3 + (i % 7) / 8 + row * .075) * scale)
    for (let x = 0; x < width; x++) {
      const shade = gradient * (x / width - .5)
      const ink = Math.abs(row) < 21 ? line[x * scale + offset] : 0
      const noise = x * 31 + y * 13 + i
      const gray = dim ? 172 + shade - 87 * ink + noise % 9 : 185 + shade - 128 * ink + noise % 5
      const p = (y * width + x) * 4
      data[p] = data[p + 1] = data[p + 2] = gray
    }
  }
  return { code, canvas: { width, height, getContext: () => ({ getImageData: () => ({ data }) }) } }
}

test("narrow JANs under blur and uneven light do not turn into a different product", () => {
  let correct = 0
  for (const [size, start] of [[96,0], [200,1000], [140,3000], [128,5100]]) {
    for (let i = start + 1; i <= start + size; i++) {
      const unit = 2.05 + ((i * 73) % 190) / 100
      const blur = unit * (.20 + ((i * 37) % 41) / 100)
      const gradient = (i * 51) % 121
      for (const bad of [false, true]) {
        const { canvas, code } = sample(i, unit, blur, gradient, 48, bad)
        const hits = decodeEanFromCanvas(canvas, { requireConsensus: true })
        if (!hits.length) continue
        assert.equal(bad, false, `accepted invalid JAN ${code}`)
        assert.deepEqual(hits.map(hit => hit.rawValue), [code])
        correct++
      }
    }
  }
  assert.ok(correct >= 540, `only ${correct} of 564 valid symbols decoded`)
})

test("weak contrast and sensor noise still allow upright and rotated labels", () => {
  let correct = 0
  for (let i = 8001; i <= 8100; i++) {
    const unit = 2.08 + ((i * 53) % 202) / 100
    const blur = unit * (.16 + ((i * 31) % 43) / 100)
    for (const bad of [false, true]) {
      const { canvas, code } = sample(i, unit, blur, (i * 51) % 121, 110, bad, false, true)
      if (i % 2 === 0) new Uint32Array(canvas.getContext().getImageData().data.buffer).reverse()
      const hits = decodeEanFromCanvas(canvas, { requireConsensus: true })
      if (!hits.length) continue
      assert.equal(bad, false)
      assert.deepEqual(hits.map(hit => hit.rawValue), [code])
      correct++
    }
  }
  assert.ok(correct >= 96, `only ${correct} of 100 low-contrast symbols decoded`)
})

test("a genuine EAN-8 still scans in both orientations", () => {
  const { canvas, code } = sample(9, 3, .4, 50, 48, false, true)
  const pixels = canvas.getContext().getImageData().data
  for (let turn = 0; turn < 2; turn++) {
    const hits = decodeEanFromCanvas(canvas, { requireConsensus: true })
    assert.deepEqual(hits.map(hit => hit.rawValue), [code])
    new Uint32Array(pixels.buffer).reverse()
  }
})

test("an empty native detection still allows a software JAN read on the same frame", async () => {
  const original = globalThis.BarcodeDetector
  let calls = 0
  globalThis.BarcodeDetector = class {
    static async getSupportedFormats() { return ["ean_13", "ean_8", "upc_a", "upc_e", "code_128"] }
    async detect() { calls++; return [] }
  }
  try {
    const { canvas, code } = sample(10, 3, .65, 60)
    const scanner = await createBarcodeScanner({ live: true })
    assert.deepEqual((await scanner.detect(canvas)).map(hit => hit.rawValue), [code])
    assert.equal(calls, 1)
  } finally {
    if (original === undefined) delete globalThis.BarcodeDetector
    else globalThis.BarcodeDetector = original
  }
})

test("a short barcode between grid rows needs confirmation from a different row", () => {
  const { canvas, code } = sample(42, 3, .45, 20, 720)
  const data = canvas.getContext().getImageData().data
  const stride = canvas.width * 4
  // The coarse grid checks 351, 360 and 369. Only 360 intersects these bars.
  const row = data.slice(360 * stride, 361 * stride)
  data.fill(255)
  data.set(row, 360 * stride)
  const read = () => decodeEanFromCanvas(canvas, { requireConsensus: true })
  assert.deepEqual(read(), [])
  data.set(row, 363 * stride)
  assert.deepEqual(read().map(hit => hit.rawValue), [code])
})

test("interpolated JANs near two pixels per module reject false products and invalid checksums", () => {
  let correct = 0
  const cases = Array.from({ length: 128 }, (_, n) => [7000 + n, 1.76, 1.98])
  // Distorted symbols that can give another valid checksum in integer or sharpened reads.
  for (const i of [10038, 21756, 35840]) cases.push([i, 1.74, 1.99])
  for (const i of [10275, 10604, 21378, 22714, 35748, 58586, 83285, 83552, 83794, 84070]) cases.push([i, 2.02, 3.98])
  for (const [i, lo, hi] of cases) {
    const unit = lo + (hi - lo) * ((i * 173) % 997) / 997
    const blur = unit * (.17 + ((i * 31) % 46) / 100)
    for (const bad of [false, true]) {
      const { canvas, code } = sample(i, unit, blur, (i * 51) % 121, 48, bad, false, i % 3 === 0)
      if (i % 2) new Uint32Array(canvas.getContext().getImageData().data.buffer).reverse()
      const hits = decodeEanFromCanvas(canvas, { requireConsensus: true })
      if (!hits.length) continue
      assert.equal(bad, false, `accepted invalid JAN ${code}`)
      assert.deepEqual(hits.map(hit => hit.rawValue), [code])
      if (i < 7128 && hits[0].boundingBox.width < 190) correct++
    }
  }
  assert.ok(correct >= 112, `only ${correct} of 128 narrow symbols decoded`)
})

test("diagonal rescue keeps separate votes and returns the JAN centre in the original frame", () => {
  const width = 480, height = 240
  const data = new Uint32Array(width * height)
  const frame = { width, height, getContext: () => ({
    getImageData: () => ({ data: new Uint8ClampedArray(data.buffer) }),
  }) }
  function add(i, centre, tilt, bad = false) {
    const { canvas, code } = sample(i, 3, .75, 45, 48, bad)
    const src = new Uint32Array(canvas.getContext().getImageData().data.buffer)
    for (let x = 0; x < width; x++) {
      const y = centre + Math.round((x - width / 2) * tilt)
      for (let j = -12; j <= 12; j++) data[x + (y + j) * width] = src[x + (24 + j) * width]
    }
    return code
  }
  const read = () => decodeEanFromCanvas(frame, { requireConsensus: true })
  for (const slope of [-.21, -.14, .14, .21]) {
    data.fill(0xffffffff)
    const code = add(21, 120, slope)
    const [hit] = read()
    assert.equal(hit?.rawValue, code)
    assert.equal(Math.sign(hit.slope), Math.sign(slope))
    const box = hit.boundingBox
    const expectedY = 120 + (box.x + box.width / 2 - width / 2) * slope
    assert.ok(Math.abs(box.y - expectedY) < 10)
    data.fill(0xffffffff)
    add(21, 120, slope, true)
    assert.deepEqual(read(), [])
  }
  data.fill(0xffffffff)
  const a = add(12, 62, .18)
  const b = add(71, 178, -.18)
  assert.deepEqual(read().map(hit => hit.rawValue).sort(), [a,b].sort())
})
