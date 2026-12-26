import test from "node:test"
import assert from "node:assert/strict"
import { matchNearbyPrices, nearbyPricePairs } from "../src/lib/shelf-nearby-prices.mjs"
import { findShelfAmountLines, prepareAmountLines } from "../src/lib/shelf-price-regions.mjs"
import { decodeEanFromCanvas } from "../src/lib/ean-decoder.mjs"

const barcode = { x: .25, y: .5, width: .5 }
const at = (x, y) => ({ x, y, width: 70, height: 24 })

test("allow prices in all four directions but never pair across the barcode", () => {
  for (const [x, y] of [[140,100],[140,204],[12,145],[320,145]]) {
    const a = at(x, y), b = at(x, y + 38)
    assert.deepEqual(nearbyPricePairs([a,b], 400, 360, barcode), [[a,b]])
  }
  assert.deepEqual(nearbyPricePairs([at(140,138),at(140,202)], 400, 360, barcode), [])
})

test("only promote a unique, independently read, confident tax pair", () => {
  const a = at(140,100), b = at(140,138), c = at(140,202), d = at(140,242)
  const pairs = nearbyPricePairs([a,b,c,d], 400, 360, barcode)
  assert.deepEqual(pairs, [[a,b], [c,d]])
  const readings = new Map([a,b,c,d].map((line, i) => [line, { value: [980,1078,1280,1408][i], confidence: 90 }]))
  assert.equal(matchNearbyPrices(pairs, readings), null)
  readings.delete(d)
  assert.equal(matchNearbyPrices(pairs, readings), "1078")
  readings.get(b).confidence = 28
  assert.equal(matchNearbyPrices(pairs, readings), "")
  readings.delete(b)
  assert.equal(matchNearbyPrices(pairs, readings), "")
})

test("software reader requires two scanlines even under a strong light gradient", () => {
  const bits = "10100010110100111001100100100110100001001110101010100111010100001000100100100011101001011100101"
  const width = 480, height = 720
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  const canvas = { width, height, getContext: () => ({ getImageData: () => ({ data }) }) }
  const read = () => decodeEanFromCanvas(canvas, { requireConsensus: true })
  for (const y of [369,378]) {
    for (let x = 0; x < width; x++) {
      const ink = bits[Math.floor((x - 50) / 4)] === "1"
      data.fill(80 + x / 3 - (ink ? 65 : 0), (y * width + x) * 4, (y * width + x) * 4 + 3)
    }
    if (y === 369) assert.deepEqual(read(), [])
  }
  const [hit] = read()
  assert.equal(hit?.rawValue, "4901234567894")
  assert.equal(hit.boundingBox.y, 373.5)
})

test("small price columns beside a wide JAN exclude diagonal codes and fine print under bars", () => {
  const a = { x: 140, y: 527, width: 59, height: 17 }
  const b = { x: 155, y: 555, width: 29, height: 17 }
  const anchor = { x: .51, y: .5, width: .40 }
  const pairs = lines => nearbyPricePairs(lines, 900, 1200, anchor)
  assert.deepEqual(pairs([a, b]), [[a, b]])
  assert.deepEqual(pairs([a, { ...b, x: 190 }]), [])
  assert.deepEqual(pairs([{ ...a, x: 510, y: 700 }, { ...b, x: 515, y: 725 }]), [])
  assert.deepEqual(pairs([a, { ...b, height: 9 }]), [])
})

test("a wider second price row still blocks a conflicting auto-fill", () => {
  const anchor = { x: 270 / 760, y: 374 / 540, width: 240 / 760 }
  const lines = [
    { x: 164, y: 198, width: 186, height: 83 },
    { x: 426, y: 240, width: 92, height: 40 },
    { x: 182, y: 100, width: 92, height: 40 },
    { x: 364, y: 99, width: 123, height: 42 },
  ]
  const pairs = nearbyPricePairs(lines, 760, 540, anchor)
  const readings = new Map(lines.map((line, i) => [line, { value: [598,657,980,1078][i], confidence: 91 }]))
  assert.equal(matchNearbyPrices(pairs, readings), null)
  lines[3].y += 20
  assert.equal(matchNearbyPrices(nearbyPricePairs(lines, 760, 540, anchor), readings), "657")
})

test("two threshold passes read pixels once and never mix exposures", () => {
  const original = globalThis.document
  const width = 220, height = 96
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (const [top, gray] of [[12, 0], [52, 186]]) {
    for (const x of [50, 62, 74]) {
      for (let y = top; y < top + 20; y++) data.fill(gray, (y * width + x) * 4, (y * width + x + 7) * 4)
    }
  }
  let reads = 0
  globalThis.document = { createElement: () => ({ getContext: () => ({
    drawImage() {}, getImageData() { reads++; return { data } },
  }) }) }
  try {
    const source = { width, height }
    const find = prepareAmountLines(source)
    const split = find({ separate: true })
    const regular = find()
    assert.ok(split.length > 0 && regular.length > split.length, JSON.stringify([split, regular]))
    assert.deepEqual(find({ separate: true }), split)
    assert.equal(reads, 1)
    assert.deepEqual(findShelfAmountLines(source), regular)
    data.fill(255)
    assert.deepEqual(findShelfAmountLines(source), [])
    assert.deepEqual(find(), regular)
  } finally {
    if (original === undefined) delete globalThis.document
    else globalThis.document = original
  }
})
