import test from "node:test"
import assert from "node:assert/strict"
import { productCode, shelfBatchState, validShelfPrice } from "../src/lib/admin-shelf-scan.mjs"
import { catalogGtin } from "../src/lib/gtin.mjs"

const row = { store: { id: "a" }, member: false, code: "4901234567894", price: "3456" }
const examples = [
  [[], "empty"], [[row], "ready"], [[row, { ...row, code: "" }], "invalid-code"],
  [[{ ...row, price: "0" }], "invalid-price"], [[row, { ...row, code: "04901234567894" }], "duplicate"],
  [[row, { ...row, member: true }], "ready"], [[row, { ...row, store: { id: "b" } }], "ready"],
]
test("reports the first actionable row and preserves the previous save eligibility", () => {
  for (const [rows, idlePhase] of examples) {
    for (const busy of ["", "scan", "save"]) for (const streaming of [false, true]) {
      const state = shelfBatchState(rows, busy, streaming)
      assert.equal(state.phase, busy === "save" ? "saving" : streaming ? "scanning" : busy ? "processing" : idlePhase)
      const keys = rows.map(r => JSON.stringify([catalogGtin(productCode(r.code)), r.store.id, r.member]))
      const previouslyAllowed = !busy && !streaming && rows.length > 0 &&
        rows.every(r => productCode(r.code) && validShelfPrice(r.price)) && new Set(keys).size === rows.length
      assert.equal(state.phase === "ready", previouslyAllowed)
    }
  }
  assert.equal(shelfBatchState([row, { ...row, price: "" }], "", false).line, 2)
})
