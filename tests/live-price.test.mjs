import test from "node:test"
import assert from "node:assert/strict"
import { decidePrice, readBurst } from "../src/lib/live-price.mjs"

const paired = { price: "1408", layout: "above" }
test("one frame or unpaired numbers cannot approve a price", async () => {
  const result = await readBurst([{ time: 1 }, { time: 1 }], () => paired)
  assert.equal(result.price, "")
  assert.deepEqual(result.candidates, ["1408"])
  assert.equal(decidePrice([{price:"500"}, {price:"500"}]).price, "")
})
test("different prices and historical outliers are held for review", () => {
  const conflict = decidePrice([paired, { price: "1488" }, paired])
  assert.equal(conflict.price, "")
  assert.deepEqual(conflict.candidates, ["1408", "1488"])
  assert.equal(decidePrice([paired, paired], 320).price, "")
  assert.equal(decidePrice([paired, paired], 1380).price, "1408")
})
test("a failed read does not discard the next two frames", async () => {
  const frames = [1,2,3].map(time => ({ time }))
  const result = await readBurst(frames, ({time}) => {
    if (time === 1) throw Error("bad image")
    return paired
  })
  assert.equal(result.price, "1408")
  assert.equal((await readBurst(frames, () => paired)).readings.length, 2)
})
