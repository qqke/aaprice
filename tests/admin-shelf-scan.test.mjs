import assert from "node:assert/strict"
import test from "node:test"
import { printedGross } from "../src/lib/shelf-stacked-price.mjs"
import { classifyShelfCodes, createShelfReader, parseShelfList, preferredShelfPrice, productCode } from "../src/lib/admin-shelf-scan.mjs"

test("uses JAN from supported QR payloads without following the URL", () => {
  assert.equal(productCode("４９０１２３４５６７８９４"), "4901234567894")
  assert.equal(productCode("https://prices.stbf.online/scan/?jan=4901234567894"), "4901234567894")
  assert.equal(productCode("https://id.example/01/04901234567894"), "04901234567894")
  assert.equal(productCode("https://example.test/item123?category=4901234567894"), "")
  assert.equal(productCode("javascript:alert(4901234567894)"), "")
})

test("reads GS1 qualifiers, labelled JAN and mixed-case QR fields", () => {
  for (const raw of ["(01)04901234567894(10)LOT", "]C1010490123456789410LOT", "https://id.example/01/04901234567894/10/LOT"]) {
    assert.equal(productCode(raw), "04901234567894")
  }
  assert.equal(productCode("JAN: 4901234567894"), "4901234567894")
  assert.equal(productCode("https://example.test/?JAN_CODE=4901234567894"), "4901234567894")
  assert.match(classifyShelfCodes(["ESL-A15"]).message, /商品码|商品条码|JAN/)
  assert.match(classifyShelfCodes([]).message, /清晰|读到|识别|条码/)
  assert.match(classifyShelfCodes(["4901234567894", "4987188161027"]).message, /多个/)
  assert.equal(classifyShelfCodes(["4901234567894", "04901234567894"]).code, "04901234567894")
})

test("uses the phone's available formats even if a different format is unsupported", async () => {
  const original = globalThis.BarcodeDetector
  try {
    globalThis.BarcodeDetector = class {
      static async getSupportedFormats() { return ["qr_code", "ean_13"] }
      constructor({ formats }) { assert.deepEqual(formats.sort(), ["ean_13", "qr_code"]) }
      async detect() { return [{ rawValue: "4901234567894" }] }
    }
    const read = await createShelfReader()
    assert.equal((await read({})).code, "4901234567894")
  } finally {
    if (original) globalThis.BarcodeDetector = original
    else delete globalThis.BarcodeDetector
  }
})

test("accepts pasted spreadsheet rows and identifies malformed rows before importing", () => {
  assert.deepEqual(parseShelfList("4901234567894\t3,456\n\n４９８７１８８１６１０２７, ￥１０８０"), [
    { code: "4901234567894", price: "3456" }, { code: "4987188161027", price: "1080" },
  ])
  assert.throws(() => parseShelfList("4901234567894 3456\n4901234567894 -10"), /第 2 行/)
})

test("prefills one gross price, preferring an explicit tax label and then the highest matching gross amount", () => {
  assert.equal(preferredShelfPrice("150\n3,200\n３４５６"), "3456")
  assert.equal(preferredShelfPrice("3200\n3456\n1000\n1100\n9876"), "3456")
  assert.equal(preferredShelfPrice("通常 4000円\n税込 3,456円"), "3456")
  assert.equal(preferredShelfPrice("1080円(税込)\n2000円\n1200円(税込)"), "1200")
  assert.equal(preferredShelfPrice("150\n3456"), "3456")
  assert.equal(preferredShelfPrice("5000mg 4901234567894 8%"), "")
})

test("OCR punctuation after yen amounts preserves printed tax pairs and excludes decimal fragments", () => {
  assert.equal(preferredShelfPrice("41005\n3200.\n1 3456", { requireTaxEvidence: true }), "3456")
  assert.equal(preferredShelfPrice("3,200,\n3,456.", { requireTaxEvidence: true }), "3456")
  assert.equal(preferredShelfPrice("3.456"), "")
})

test("uses only an observed lower price supported by the upper printed amount", () => {
  for (const [net, gross, expected] of [
    ["4,300", "4,730", "4730"], ["4,100", "4,510", "4510"], ["5,500", "6.050", "6050"],
    ["4,100", "14510", ""], ["4,100", "", ""], ["4510", "4100", ""],
    ["4,100", "4,428 4,510", ""],
  ]) assert.equal(printedGross(net, gross), expected)
})

test("carries the detected linear barcode position into price matching and flags multiple products", async t => {
  let items = [{ rawValue: "4973167383469", format: "ean_13", boundingBox: { x: 90, y: 60, width: 130, height: 20 } }]
  const original = globalThis.BarcodeDetector
  t.after(() => { if (original) globalThis.BarcodeDetector = original; else delete globalThis.BarcodeDetector })
  globalThis.BarcodeDetector = class {
    static async getSupportedFormats() { return ["ean_13"] }
    async detect() { return items }
  }
  const read = await createShelfReader()
  const frame = { width: 400, height: 200 }
  assert.deepEqual((await read(frame)).barcode, { x: 90 / 400, y: 70 / 200, width: 130 / 400 })
  items = [...items, { rawValue: "4973167383483" }]
  const ambiguous = await read(frame)
  assert.equal(ambiguous.code, "")
  assert.equal(ambiguous.multiple, true)
})

test("live native JAN detection only deskews when both long edges agree", async t => {
  const original = globalThis.BarcodeDetector
  t.after(() => { if (original) globalThis.BarcodeDetector = original; else delete globalThis.BarcodeDetector })
  const box = { x: 10, y: 20, width: 240, height: 80 }
  const points = [{x:10,y:20}, {x:250,y:68}, {x:250,y:100}, {x:10,y:52}]
  globalThis.BarcodeDetector = class {
    static async getSupportedFormats() { return ["ean_13"] }
    async detect() { return [{ rawValue: "4901234567894", format: "ean_13", boundingBox: box, cornerPoints: points }] }
  }
  const frame = { width: 400, height: 240 }
  const read = await createShelfReader({ live: true })
  assert.equal((await read(frame)).barcode.slope, .2)
  points.reverse()
  assert.equal((await read(frame)).barcode.slope, .2)
  assert.equal((await (await createShelfReader())(frame)).barcode.slope, undefined)
  points[0].y += 24
  assert.equal((await read(frame)).barcode.slope, undefined)
})
