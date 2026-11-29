import assert from "node:assert/strict"
import test from "node:test"
import { productCode, shelfPriceChoices } from "../src/lib/admin-shelf-scan.mjs"

test("uses JAN from supported QR payloads without following the URL", () => {
  assert.equal(productCode("４９０１２３４５６７８９４"), "4901234567894")
  assert.equal(productCode("https://prices.stbf.online/scan/?jan=4901234567894"), "4901234567894")
  assert.equal(productCode("https://id.example/01/04901234567894"), "04901234567894")
  assert.equal(productCode("https://example.test/item123?category=4901234567894"), "")
  assert.equal(productCode("javascript:alert(4901234567894)"), "")
})

test("suggests the unique tax-inclusive pair despite pack-size text and leaves ambiguous prices for review", () => {
  assert.deepEqual(shelfPriceChoices("150\n3,200\n３４５６"), { price: "3456", choices: [3456, 150, 3200] })
  assert.equal(shelfPriceChoices("3200\n3456\n1000\n1100").price, "")
  assert.deepEqual(shelfPriceChoices("150\n3456"), { price: "", choices: [150, 3456] })
})
