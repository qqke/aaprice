import test from "node:test"
import assert from "node:assert/strict"
import { adjacentGrossFromText } from "../src/lib/shelf-stacked-price.mjs"

test("side by side net and gross price on the supplied label", () => {
  assert.equal(adjacentGrossFromText("980\n1078\n10%"), "1078")
  assert.equal(adjacentGrossFromText("980\n1,078"), "1078")
  assert.equal(adjacentGrossFromText("980\n1078\n150"), "")
  assert.equal(adjacentGrossFromText("980\n1180"), "")
})
