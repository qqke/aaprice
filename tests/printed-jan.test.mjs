import test from "node:test"
import assert from "node:assert/strict"
import { matchesPrintedBars, printedJanCandidates } from "../src/lib/printed-jan.mjs"

test("printed JAN fallback requires a checksum and matching physical bars", () => {
  const reads = ["4873167383476", "4973167383475"]
  assert.deepEqual(printedJanCandidates(reads), ["4973167383476"])
  assert.deepEqual(printedJanCandidates(["4973167383475", "4,730"]), [])
  // Independent encoding of a different EAN (4006381333931).
  const bars = "10100011010100111010111101111010001001011001101010100001010000101000010111010010000101100110101"
  const width = 230
  const canvas = { width, getContext: () => ({
    getImageData(left, top, w, h) {
      const data = new Uint8ClampedArray(w*h*4)
      for (let i = 0; i < w*h; i++) {
        const x = Math.floor((left + i%w - 18)/2)
        data.fill(bars[x] === "1" ? 24 : 220, 4*i, 4*i+4)
      }
      return {data}
    },
  }) }
  const box = {left: 17, right: 209, top: 20, bottom: 45}
  assert.ok(matchesPrintedBars(canvas, box, "4006381333931"))
  assert.equal(matchesPrintedBars(canvas, box, "4973167383476"), false)
})
