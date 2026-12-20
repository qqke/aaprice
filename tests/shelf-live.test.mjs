import test from "node:test"
import assert from "node:assert/strict"
import { createLivePriceQueue, needsLivePrice } from "../src/lib/shelf-live-queue.mjs"
import { readBurst } from "../src/lib/live-price.mjs"

test("a slow frame yields to other JANs without running two OCR calls together", async () => {
  const queue = createLivePriceQueue(2)
  const gate = Promise.withResolvers()
  const calls = []
  let running = false
  const scan = id => queue.run(id, enqueue => readBurst([1, 2, 3].map(time => ({ time })), frame =>
    enqueue(async () => {
      assert.equal(running, false)
      running = true
      calls.push(id + frame.time)
      if (id === "A" && frame.time === 1) await gate.promise
      running = false
      if (id === "A" && frame.time === 1) throw Error("bad frame")
      return { price: id === "A" ? "657" : "404", layout: "paired" }
    })))
  const a = scan("A")
  const b = scan("B")
  assert.equal(queue.full, true)
  assert.equal(queue.pending("A"), true)
  await assert.rejects(scan("C"))
  gate.resolve()
  assert.equal((await a).price, "657")
  assert.equal((await b).price, "404")
  assert.deepEqual(calls, ["A1", "B1", "A2", "B2", "A3"])
  assert.equal(queue.count, 0)
})

test("a duplicate cannot take a second slot and a rejected job releases its slot", async () => {
  const queue = createLivePriceQueue()
  const gate = Promise.withResolvers()
  const first = queue.run("A", () => gate.promise)
  await assert.rejects(queue.run("A", () => {}))
  gate.reject(new Error("failed"))
  await assert.rejects(first)
  assert.equal(await queue.run("A", enqueue => enqueue(() => 42)), 42)
  assert.equal(queue.count, 0)
})

test("late OCR cannot overwrite a manual edit, saved attempt or changed quote", () => {
  const row = { id: "a", store: { id: "store" }, code: "4901234567894" }
  assert.equal(needsLivePrice(row), true)
  for (const patch of [{ priceEdited: true }, { price: "404" }, { attempted: true },
    { member: true }, { store: { id: "other" } }, { code: "4901234567895" }, { id: "b" }]) {
    assert.equal(needsLivePrice({ ...row, ...patch }, row), false)
  }
  assert.equal(needsLivePrice(undefined, row), false)
})
