import test from "node:test"
import assert from "node:assert/strict"
import { amountPairs } from "../src/lib/shelf-price-regions.mjs"
import { recognizeShelfPrice } from "../src/lib/admin-shelf-ocr.mjs"
import { readLabelPair } from "../src/lib/shelf-stacked-price.mjs"
import { decidePrice } from "../src/lib/live-price.mjs"

const barcode = { x: .3, y: .55, width: .4 }
const large = { x: 110, y: 130, width: 156, height: 80 }
const small = { x: 330, y: 170, width: 78, height: 40 }

test("pairing allows reversed sides, vertical stacking and slight misalignment", () => {
  for (const gross of [small, { ...small, x: 8, y: 164 }, { ...small, x: 154, y: 225 }]) {
    assert.deepEqual(amountPairs([gross, large], 240), [[large, gross]])
  }
  for (const other of [{ ...small, x: 520 }, { ...small, height: 20 }, { ...small, y: 50 }]) {
    assert.deepEqual(amountPairs([other, large], 240), [])
  }
})

// Synthetic dark strokes exercise the real region detector. Only the text
// returned by Tesseract is stubbed, so CI needs no photos or OCR downloads.
function label(t, groups = [large, small]) {
  const before = globalThis.document
  t.after(() => { if (before) globalThis.document = before; else delete globalThis.document })
  const ctx = {
    drawImage() {}, fillRect() {},
    getImageData(x, y, width, height) {
      const data = new Uint8ClampedArray(width * height * 4).fill(255)
      if (width === 600 && height === 330) {
        for (const line of groups) {
          const step = line.width / 3
          for (let row = line.y; row < line.y + line.height; row++) {
            for (let i = 0; i < 3; i++) {
              const start = (row * width + line.x + i * step) * 4
              data.fill(0, start, start + (step - 5) * 4)
            }
          }
        }
      }
      return { data }
    },
  }
  globalThis.document = { createElement: () => ({ getContext: () => ctx }) }
  return { width: 600, height: 600, getContext: () => ctx }
}

test("paired prices get layout evidence in two reads and still need two frames", async t => {
  const source = label(t)
  for (const [net, gross] of [["598", "657"], ["368", "404"], ["528", "580"], ["1,000", "1080"]]) {
    let calls = 0
    const worker = { recognize: async () => ({ data: { text: [net, gross][calls++], confidence: 95 } }) }
    const evidence = {}
    const price = await recognizeShelfPrice(worker, source, { barcode, evidence, photoBoxes: [] })
    assert.equal(price, gross)
    assert.equal(calls, 2)
    assert.equal(evidence.layout, "paired")
    assert.equal(decidePrice([{ price, ...evidence }]).price, "")
    assert.equal(decidePrice([{ price, ...evidence }, { price, ...evidence }]).price, gross)
  }
})

test("do not promote uncertain digits, JAN chunks or inconsistent amounts", async t => {
  const source = label(t)
  for (const [text, confidence] of [["657", 30], ["657 1", 95], ["4904140536367", 98], ["700", 98]]) {
    const values = [{ text: "598", confidence: 95 }, { text, confidence }]
    assert.equal(await readLabelPair({ recognize: () => ({ data: values.shift() }) }, source, barcode), "")
  }
})

test("the selected photo fallback cannot pair fragments of a full OCR transcript as 151 yen", async t => {
  const source = label(t, [])
  const text = "7 72\n27 151\n7,\n3\n098\n657\n4904 140\n30\n32"
  const worker = { recognize: async () => ({ data: { text, confidence: 25 } }) }
  assert.equal(await recognizeShelfPrice(worker, source, { photoBoxes: [] }), "")
})

test("two distinct matching pairs on one label require review", async t => {
  const source = label(t, [large, small, { ...large, y: 5 }, { ...small, y: 45 }])
  const values = ["598", "657", "368", "404"]
  const worker = { recognize: () => ({ data: { text: values.shift(), confidence: 96 } }) }
  assert.equal(await readLabelPair(worker, source, barcode), null)
})

test("a frame with multiple barcodes and no matched location skips price OCR", async t => {
  const source = label(t)
  const photoBoxes = [{ left: 10, right: 150, top: 250, bottom: 280 }, { left: 420, right: 580, top: 250, bottom: 280 }]
  const worker = { recognize: () => assert.fail("ambiguous barcode") }
  assert.equal(await recognizeShelfPrice(worker, source, { barcode, photoBoxes }), "")
})

test("worker failures propagate while difficult frames have bounded OCR cost", async t => {
  const source = label(t)
  let calls = 0
  const blank = { recognize: () => { calls++; return { data: { text: "", confidence: 0 } } } }
  const options = { barcode: { ...barcode, guide: { x: 0, y: 0, width: 1, height: 1 } }, photoBoxes: [] }
  assert.equal(await recognizeShelfPrice(blank, source, options), "")
  assert.ok(calls > 0 && calls <= 8)
  const broken = { recognize: () => { throw new Error("offline") } }
  await assert.rejects(recognizeShelfPrice(broken, source, options), /offline/)
})
