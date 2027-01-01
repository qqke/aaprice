import test from "node:test"
import assert from "node:assert/strict"
import { captureBounds, createLiveBurst, createShelfTracker, decidePrice, locateInPhoto, packBurst, readBurst, readSnapshot, sharpness } from "../src/lib/live-price.mjs"

import { createLivePriceQueue } from "../src/lib/shelf-live-queue.mjs"
import { liveLabelGuide, shelfLabelLimits } from "../src/lib/shelf-barcodes.mjs"

import { nearbyPricePairs } from "../src/lib/shelf-nearby-prices.mjs"

test("distant centred prices exclude printed JAN fragments and neighbouring fine print", () => {
  const anchor = { x: .3, width: .4, y: .5 }
  const line = (x, y) => ({ x, y, width: 48, height: 16 })
  const count = (...lines) => nearbyPricePairs(lines, 800, 640, anchor).length
  assert.equal(count(line(376, 120), line(376, 148)), 1)
  assert.equal(count(line(376, 480), line(376, 510)), 1)
  assert.equal(count(line(376, 351), line(376, 378)), 0)
  assert.equal(count(line(240, 125), line(240, 152)), 0)
  assert.equal(count(line(376, 120), line(376, 480)), 0)
  assert.equal(count(line(376, 120), line(376, 161)), 0)
})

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

test("price crops stop between side-by-side labels and ignore other shelves", () => {
  const anchor = { left: 400, right: 500, top: 200, bottom: 214 }
  const left = { left: 150, right: 250, top: 185, bottom: 197 }
  const right = { left: 700, right: 800, top: 220, bottom: 234 }
  const below = { left: 560, right: 660, top: 300, bottom: 320 }
  assert.deepEqual(shelfLabelLimits([anchor, left, right, below], anchor, 1000), [.325, .6])
  assert.deepEqual(shelfLabelLimits([anchor, below], anchor, 1000), [0, 1])
})

test("a centered JAN retains the amounts above and left without shifting its anchor", () => {
  const guide = { x: 300, y: 500, width: 400, height: 320 }
  const bounds = captureBounds(guide, 1200, 1000)
  const anchor = locateInPhoto({ x: .25, y: .5, width: .5 }, bounds, guide)
  assert.equal(bounds.x + anchor.x * bounds.width, 400)
  assert.equal(bounds.y + anchor.y * bounds.height, 660)
  assert.equal(anchor.width * bounds.width, 200)
  assert.ok(bounds.y <= 660 - 1.48 * 200)
  assert.ok(bounds.x <= 500 - 1.62 * 200)
  assert.equal(anchor.guide.width * bounds.width, guide.width)
  assert.equal(locateInPhoto(undefined, bounds, guide), undefined)
})

test("photo context clips to sensor edges", () => {
  const guide = { x: 3, y: 1, width: 400, height: 320 }
  assert.deepEqual(captureBounds(guide, 328, 405), { x: 0, y: 0, width: 405, height: 328, left: 3, top: 1 })
})

test("queued photos retain the best three distinct exposures and free canvas memory", async () => {
  const frames = [1,4,2,3].map(score => ({ time: score, score, image: {
    width: 600, height: 400, toBlob(done) { done({ score }) },
  } }))
  const images = frames.map(f => f.image)
  await packBurst(frames)
  assert.deepEqual(frames.map(f => f.blob.score), [4,3,2])
  assert.ok(images.every(i => !i.width && !i.height))
})

test("a failed JPEG encode still leaves that frame available to OCR", async () => {
  const image = { width: 40, height: 32, toBlob(done) { done(null) } }
  const frames = [{ image, score: 2 }]
  await packBurst(frames)
  assert.equal(await readSnapshot(frames[0], source => source.width), 40)
})

test("the live reader starts with one exposure and finishes on the second match", async () => {
  const burst = createLiveBurst()
  const seen = []
  burst.add({ time: 1, score: 1 })
  const result = readBurst(burst.stream(), frame => { seen.push(frame.time); return paired })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(seen, [1])
  assert.equal(burst.add({ time: 1, score: 100 }), false)
  burst.add({ time: 2, score: 1 })
  assert.equal((await result).price, "1408")
  assert.equal(burst.closed, false)
  burst.finish()
  assert.equal(burst.add({ time: 3, score: 1 }), false)
  assert.deepEqual(seen, [1, 2])
})

test("moving to a new label ends a single-frame job without inventing consensus", async () => {
  const burst = createLiveBurst()
  burst.add({ time: 1, score: 1 })
  const pending = readBurst(burst.stream(), () => paired)
  burst.finish()
  const result = await pending
  assert.equal(result.price, "")
  assert.deepEqual(result.candidates, ["1408"])
})

test("a bad initial exposure still gets the two sharpest remaining reads", async () => {
  const burst = createLiveBurst()
  for (const [time,score] of [[1,0],[2,1],[3,5],[4,9]]) burst.add({time,score})
  const seen = []
  const result = await readBurst(burst.stream(), frame => {
    seen.push(frame.time)
    return frame.time === 1 ? { price: "" } : paired
  })
  assert.deepEqual(seen, [1,4,3])
  assert.equal(result.price, "1408")
})

test("a stalled camera releases its pending read without accepting an isolated amount", async () => {
  const burst = createLiveBurst(5)
  burst.add({ time: 1, score: 1 })
  const result = await readBurst(burst.stream(), () => paired)
  assert.equal(burst.closed, true)
  assert.equal(result.price, "")
  assert.equal(result.readings.length, 1)
})

test("third exposure resolves a missed first frame before capture closes", async () => {
  const burst = createLiveBurst()
  try {
    burst.add({ time: 1, score: 1 })
    const result = readBurst(burst.stream(), frame => frame.time === 1 ? { price: "" } : paired)
    burst.add({ time: 2, score: 2 })
    burst.add({ time: 3, score: 3 })
    assert.equal((await result).price, "1408")
    assert.equal(burst.closed, false)
  } finally { burst.finish() }
})

test("a fourth exposure can still corroborate the only successful read", async () => {
  const burst = createLiveBurst()
  const seen = []
  burst.add({ time: 1, score: 1 })
  const pending = readBurst(burst.stream(), frame => {
    seen.push(frame.time)
    return frame.time >= 3 ? paired : { price: "" }
  })
  burst.add({ time: 2, score: 2 })
  burst.add({ time: 3, score: 1 })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(seen, [1, 2, 3])
  burst.add({ time: 4, score: 2 })
  assert.equal((await pending).price, "1408")
  assert.deepEqual(seen, [1, 2, 3, 4])
})

test("conflicts go to review without spending more OCR calls", async () => {
  const frames = [1,2,3,4].map(time => ({ time }))
  const result = await readBurst(frames, frame => frame.time === 2 ? { price: "1488" } : paired)
  assert.equal(result.price, "")
  assert.deepEqual(result.candidates, ["1408", "1488"])
  assert.equal(result.readings.length, 2)
  assert.equal((await readBurst(frames, () => ({ price: "" }))).readings.length, 3)
})

test("burst ranking ignores a crisp neighbouring tag outside the guide", () => {
  const original = globalThis.document
  const width = 240, height = 240
  const data = new Uint8ClampedArray(width * height * 4)
  const guide = { x: .25, y: .25, width: .5, height: .5 }
  const barcode = { x: .35, width: .3, y: .6, guide }
  const score = () => sharpness({ width, height }, barcode)
  globalThis.document = { createElement: () => ({ getContext: () => ({
    drawImage() {}, getImageData: () => ({ data }),
  }) }) }
  try {
    for (let y = 10; y < 230; y++) {
      for (let x = 4; x < 60; x += 2) data[(y * width + x) * 4 + 1] = 255
    }
    const distracted = score()
    data.fill(0)
    for (let y = 80; y < 104; y++) {
      for (let x = 85; x < 150; x += 6) data[(y * width + x) * 4 + 1] = 160
    }
    assert.ok(score() > distracted)
  } finally {
    if (original === undefined) delete globalThis.document
    else globalThis.document = original
  }
})

test("two prices on one frame cannot be overruled by later partial views", async () => {
  const promotion = { price: "", alternatives: ["1078", "1408"] }
  const result = await readBurst([1,2,3].map(time => ({ time })), frame => frame.time === 1 ? promotion : paired)
  assert.equal(result.price, "")
  assert.equal(result.readings.length, 1)
  assert.deepEqual(result.candidates, ["1078", "1408"])
  assert.equal(decidePrice([paired, promotion, paired]).price, "")
  assert.match(result.priceMessage, /多个含税价/)
})

test("release the next live capture as soon as the previous label settles", async () => {
  const queue = createLivePriceQueue()
  const burst = createLiveBurst()
  let release
  const first = queue.run("first", enqueue => enqueue(() => new Promise(resolve => { release = resolve })))
  const direct = queue.streamWhenFree(burst)
  const second = queue.run("second", () => direct)
  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(queue.count, 2)
    release()
    await first
    assert.equal(await second, true)
    assert.equal(burst.closed, false)
    assert.equal(queue.count, 0)
  } finally { burst.finish() }
})

test("a closed queued burst stays packed even if another job subsequently fails", async () => {
  const queue = createLivePriceQueue()
  let fail
  const first = queue.run("first", () => new Promise((_, reject) => { fail = reject }))
  const burst = createLiveBurst()
  const direct = queue.streamWhenFree(burst)
  burst.finish()
  assert.equal(await direct, false)
  fail(Error("worker failed"))
  await assert.rejects(first, /worker failed/)
  assert.equal(await direct, false)
  assert.equal(queue.count, 0)
})

test("an open burst is released even if the earlier job rejects", async () => {
  const queue = createLivePriceQueue()
  const burst = createLiveBurst()
  try {
    const failed = queue.run("first", async () => { throw Error("bad image") })
    const direct = queue.streamWhenFree(burst)
    await assert.rejects(failed, /bad image/)
    assert.equal(await direct, true)
    assert.equal(queue.count, 0)
  } finally { burst.finish() }
})

test("intermittent misses retain the current JAN without reusing the missing exposure", () => {
  const tracker = createShelfTracker()
  assert.equal(tracker.observe("A", 0), "new")
  tracker.accept("A")
  for (let i = 1; i <= 30; i++) {
    assert.equal(tracker.observe(i % 2 ? "" : "A", i * 80), i % 2 ? "gap" : "same")
  }
  assert.equal(tracker.observe("", 2480), "gap")
  assert.equal(tracker.observe("B", 2560), "new")
  // A rejected capture (backpressure) may try the same code again.
  assert.equal(tracker.observe("B", 2670), "new")
  tracker.accept("B")
  assert.equal(tracker.observe("", 2920), "empty")
  assert.equal(tracker.observe("B", 3000), "new")
})

test("a timer callback cannot decode the same media timestamp twice", () => {
  const tracker = createShelfTracker()
  assert.equal(tracker.fresh(0), true)
  assert.equal(tracker.fresh(0), false)
  assert.equal(tracker.fresh(.067), true)
  assert.equal(tracker.fresh(.067), false)
  assert.equal(tracker.fresh(undefined), true)
  assert.equal(tracker.fresh(undefined), true)
})

test("two brief views of the same price pair can corroborate each other", async () => {
  const read = () => ({ price: "1078", layout: "paired" })
  const first = await readBurst([{ time: 12 }], read)
  assert.equal(first.price, "")
  const [prior] = first.readings
  const retry = (time, fn = read, previous) => readBurst([{ time }], fn, previous, prior)
  assert.equal((await retry(12.8)).price, "1078")
  for (const time of [12, 11, 18, undefined]) assert.equal((await retry(time)).price, "")
  assert.equal((await retry(13, () => ({ price: "1078" }))).price, "")
  assert.equal((await retry(13, () => ({ ...read(), price: "1079" }))).price, "")
  assert.equal((await retry(13, read, 400)).price, "")
  const conflict = await readBurst([{ time: 13 }, { time: 14 }],
    frame => frame.time === 13 ? read() : paired, undefined, prior)
  assert.equal(conflict.price, "")
  assert.deepEqual(conflict.candidates, ["1078", "1408"])
})

test("live price region stays in the guide and excludes adjacent JANs on both sides", () => {
  const middle = { left: 300, right: 500, top: 100, bottom: 160 }
  const left = { ...middle, left: 20, right: 220 }
  const right = { ...middle, left: 600, right: 840 }
  const boxes = [left, middle, right]
  const guide = { x: .1, y: .15, width: .8, height: .7 }
  const bounded = liveLabelGuide(guide, boxes, middle, 1000)
  assert.equal(bounded.x, .26)
  assert.equal(bounded.x + bounded.width, .55)
  assert.equal(bounded.y, guide.y)
  assert.equal(bounded.height, guide.height)
  assert.equal(liveLabelGuide(undefined, boxes, middle, 1000), undefined)
  for (const other of [{ ...left, right: 310 }, { ...left, top: 205, bottom: 265 }]) {
    assert.equal(liveLabelGuide(guide, [middle, other], middle, 1000), undefined)
  }
})
