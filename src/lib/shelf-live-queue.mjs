import { quoteKey } from "./shelf-throughput.mjs"

export function needsLivePrice(row, original = row) {
  return Boolean(row && row.id === original.id && row.code === original.code &&
    quoteKey(row) === quoteKey(original) && !row.price && !row.priceEdited && !row.attempted)
}

// One worker, one frame per turn. A slow label releases its place while
// waiting for more exposures. Its next frame goes behind other ready labels.
export function createLivePriceQueue(limit = 12) {
  const pending = new Map()
  let tail = Promise.resolve()
  function enqueue(read) {
    const result = tail.then(read)
    tail = result.catch(() => {})
    return result
  }
  return {
    get count() { return pending.size },
    get full() { return pending.size >= limit },
    pending(id) { return pending.has(id) },
    // Take the snapshot before registering the new job. If earlier work
    // drains while the camera is still sampling, use the original canvases.
    // Once capture closes, packing owns them and the choice cannot change.
    async streamWhenFree(capture) {
      if (!pending.size) return true
      await Promise.race([capture.ready, Promise.all(pending.values())])
      return !capture.closed
    },
    async run(id, process) {
      if (pending.has(id) || pending.size >= limit) throw new Error("Capture queue unavailable")
      let release
      pending.set(id, new Promise(resolve => { release = resolve }))
      try { return await process(enqueue) }
      finally { pending.delete(id); release() }
    },
  }
}
