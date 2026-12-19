import test from "node:test"
import assert from "node:assert/strict"
import { matchNearbyPrices, nearbyPricePairs } from "../src/lib/shelf-nearby-prices.mjs"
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
