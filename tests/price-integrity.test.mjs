import test from "node:test"
import assert from "node:assert/strict"
import { isTaxPair, findMatchingGrossAmounts } from "../src/lib/tax-price.mjs"
import { preferredShelfPrice } from "../src/lib/admin-shelf-scan.mjs"
import { readShelfDraft, saveShelfChunks } from "../src/lib/shelf-throughput.mjs"

test("OCR rejects one-yen false positives and agrees with integer rounding at both tax rates", () => {
  assert.equal(preferredShelfPrice("50 56", { requireTaxEvidence: true }), "")
  for (let net = 1; net <= 100000; net++) {
    const candidates = [108, 110].flatMap(rate => {
      const floor = Math.floor(net * rate / 100)
      return [floor - 1, floor, floor + 1, floor + 2]
    })
    const expected = candidates.filter(gross => net >= 10 && gross > net &&
      [8, 10].some(rate => [Math.floor(net * rate / 100), Math.ceil(net * rate / 100)].includes(gross - net)))
    assert.deepEqual(findMatchingGrossAmounts([net, net, net], candidates), expected)
    assert.deepEqual(candidates.filter(gross => isTaxPair(net, gross)), expected)
  }
})

test("damaged drafts retain the original payload and identify the invalid row", t => {
  const invalid = JSON.stringify([[{ id: "store" }], [["row", "missing", "96385074", "120", false, "2026-12-06"]]])
  const previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage")
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: { getItem: () => invalid } })
  t.after(() => previous ? Object.defineProperty(globalThis, "sessionStorage", previous) : delete globalThis.sessionStorage)
  assert.throws(() => readShelfDraft("user"), /row 1/)
})

test("a reused retry ID in the next chunk fails before the first write", async () => {
  const rows = Array.from({ length: 65 }, (_, i) => ({ id: String(i % 64) }))
  const handlers = Object.fromEntries(["lookup", "write", "previous", "checkpoint", "complete", "active", "describeError"]
    .map(name => [name, () => assert.fail(`unexpected side effect: ${name}`)]))
  await assert.rejects(saveShelfChunks(rows, handlers), /row 65 needs a unique retry id/)
})

test("a conflicting exact barcode on page two survives a dropped response body", async t => {
  globalThis.__APriceConfig = { supabaseUrl: "https://catalog.example", supabaseAnonKey: "fixture" }
  t.after(() => { delete globalThis.__APriceConfig })
  const { fetchShelfProducts } = await import("../src/lib/aprice-api.mjs")
  const code = "96385074"
  const offsets = []
  t.mock.method(globalThis, "fetch", async url => {
    const offset = Number(url.searchParams.get("offset"))
    offsets.push(offset)
    if (offsets.length === 2) return { text: async () => { throw new TypeError("connection reset during body") } }
    return Response.json(offset === 0 ? Array.from({ length: 256 }, (_, i) => ({
      id: String(i), barcode: i === 0 ? code : "000096385074",
    })) : [{ id: "duplicate", barcode: code }])
  })
  assert.ok((await fetchShelfProducts([code])).get(code).error)
  assert.deepEqual(offsets, [0, 256, 256])
})
