import test from "node:test"
import assert from "node:assert/strict"
import { adjacentGrossFromText, pricePairAboveBarcode } from "../src/lib/shelf-stacked-price.mjs"

test("side by side net and gross price on the supplied label", () => {
  assert.equal(adjacentGrossFromText("980\n1078\n10%"), "1078")
  assert.equal(adjacentGrossFromText("980\n1,078"), "1078")
  assert.equal(adjacentGrossFromText("980\n1078\n150"), "")
  assert.equal(adjacentGrossFromText("980\n1180"), "")
})

test("reads three separate net and gross prices above their barcodes", () => {
  assert.equal(pricePairAboveBarcode("1280", "1408"), "1408")
  assert.equal(pricePairAboveBarcode("90 3680", "10 4048"), "4048")
  assert.equal(pricePairAboveBarcode("5380", "5918"), "5918")
  assert.equal(pricePairAboveBarcode("3680", "5918"), "")
  assert.equal(pricePairAboveBarcode("3680 5380", "4048 5918"), "")
})
