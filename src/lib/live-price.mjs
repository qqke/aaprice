import { loadScanImage } from "./barcode-scanner.mjs"
import { validShelfPrice } from "./admin-shelf-scan.mjs"

// Keep one retry budget across brief focus losses. A missing frame is
// never a price sample, and a different JAN always starts immediately.
export function createShelfTracker() {
  let lastTime, lastCode = "", lastSeen = -Infinity
  return {
    fresh(time) {
      if (!Number.isFinite(time)) return true
      if (time === lastTime) return false
      lastTime = time
      return true
    },
    observe(code, now) {
      if (!code) {
        if (lastCode && now - lastSeen < 250) return "gap"
        lastCode = ""
        return "empty"
      }
      lastSeen = now
      if (lastCode === code) return "same"
      lastCode = ""
      return "new"
    },
    accept(code) { lastCode = code },
  }
}

// Each observation comes from a distinct camera frame with the same decoded JAN.
export function decidePrice(readings, previous) {
  const valid = readings.filter(r => validShelfPrice(r.price))
  const alternatives = readings.flatMap(r => r.alternatives || []).filter(validShelfPrice)
  const candidates = [...new Set([...valid.map(r => r.price), ...alternatives].map(String))]
  const [value] = candidates
  const unusual = previous > 0 && (value > previous * 1.5 || value < previous * .6)
  const supported = valid.length >= 2 && valid.some(r => r.layout)
  const price = candidates.length === 1 && supported && !unusual ? value : ""
  const priceMessage = price ? "" : alternatives.length > 1 ? "价签上有多个含税价，请核对价格和会员条件" :
    candidates.length > 1 ? "多帧读数不一致" :
    unusual ? "与上次保存价格差异较大" : value ? "请确认价签上的含税价" : "未读到价格，请看图补录"
  return { price, candidates, priceMessage, previous }
}

export function sharpness(source, barcode) {
  const small = document.createElement("canvas")
  small.width = 240
  // Score detail on all sides of the JAN without counting the stripes.
  const height = source.height
  small.height = Math.max(2, Math.round(height * 240 / source.width))
  const ctx = small.getContext("2d")
  ctx.drawImage(source, 0, 0, source.width, height, 0, 0, small.width, small.height)
  const pixels = ctx.getImageData(0, 0, small.width, small.height).data
  let score = 0
  const stride = small.width * 4
  const left = barcode?.x * small.width, right = left + barcode?.width * small.width
  const center = barcode?.y * small.height
  // Off-guide text and other barcodes can be much sharper than the target.
  // Rate only the preview area used by the nearby-price reader. Keep the
  // full exposure for OCR fallback and review.
  const guide = barcode?.guide
  const x0 = guide ? Math.ceil(guide.x * small.width) + 1 : 1
  const x1 = guide ? Math.floor((guide.x + guide.width) * small.width) : small.width
  const y0 = guide ? Math.ceil(guide.y * small.height) + 1 : 1
  const y1 = guide ? Math.floor((guide.y + guide.height) * small.height) : small.height
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (x >= left && x <= right && Math.abs(y - center) < (right - left) * .18) continue
      const i = y * stride + x * 4 + 1
      const edge = 2 * pixels[i] - pixels[i - 4] - pixels[i - stride]
      score += edge * edge
    }
  }
  small.width = small.height = 0
  return score / pixels.length
}

// Only an explicit tax pair from another exposure can confirm a short rescan.
// The caller scopes the prior observation to this camera session and draft row.
export async function readBurst(frames, read, previous, prior) {
  const readings = []
  const seen = new Set()
  for await (const frame of frames) {
    if (seen.has(frame.time)) continue
    seen.add(frame.time)
    try { readings.push({ ...await read(frame), time: frame.time }) }
    catch { readings.push({ price: "" }) }
    const decision = decidePrice(readings, previous)
    // Never wait on or enqueue another OCR job once a conflict requires review.
    if (decision.price || decision.candidates.length > 1) break
    if (readings.length >= 3 && !decision.candidates.length) break
  }
  const decision = decidePrice(readings, previous)
  if (!decision.price && decision.candidates.length === 1 && prior?.layout === "paired") {
    const match = readings.find(r => r.layout === "paired" && r.price === prior.price &&
      r.time > prior.time && r.time - prior.time <= 5)
    if (match) return { ...decidePrice([...readings, prior], previous), readings }
  }
  return { ...decision, readings }
}

// Read JAN only inside the guide, but keep context from the same
// exposure. A centred JAN can otherwise cut off the large net amount.
export function captureBounds(guide, videoHeight, videoWidth) {
  const top = Math.min(guide.y, Math.round(guide.width * .48))
  const bottom = Math.min(videoHeight - guide.y - guide.height, Math.round(guide.width * .25))
  // Promotional cards often print the large amount to the left of JAN.
  const left = Math.min(guide.x, Math.round(guide.width * .34))
  const right = Math.min(videoWidth - guide.x - guide.width, Math.round(guide.width * .08))
  return { x: guide.x - left, y: guide.y - top, width: guide.width + left + right,
    height: guide.height + top + bottom, top, left }
}

export function locateInPhoto(barcode, bounds, guide) {
  if (!barcode) return
  return { ...barcode, guide: {
    x: bounds.left / bounds.width, y: bounds.top / bounds.height,
    width: guide.width / bounds.width, height: guide.height / bounds.height,
  }, x: (bounds.left + barcode.x * guide.width) / bounds.width,
    width: barcode.width * guide.width / bounds.width, y: (bounds.top + barcode.y * guide.height) / bounds.height }
}

// Only keep compressed snapshots while another label is using the OCR worker.
export async function packBurst(frames) {
  frames.sort((a,b) => b.score - a.score)
  for (const frame of frames.splice(3)) frame.image.width = frame.image.height = 0
  await Promise.allSettled(frames.map(async frame => {
    const image = frame.image
    try {
      frame.blob = await new Promise(resolve => image.toBlob(resolve, "image/jpeg", .96))
    } finally {
      if (frame.blob) {
        image.width = image.height = 0
        frame.image = null
      }
    }
  }))
}

export async function readSnapshot(frame, read) {
  if (frame.image) return read(frame.image)
  const image = await loadScanImage(frame.blob)
  try { return await read(image) }
  finally { image.width = image.height = 0 }
}

// The active reader can start immediately. Only labels waiting behind it
// need compressed frames. End the stream on agreement, timeout or a new JAN.
export function createLiveBurst(timeout = 650) {
  const frames = []
  let closed = false, wake
  const ready = new Promise(resolve => { wake = resolve })
  let second, third
  const pair = new Promise(resolve => { second = resolve })
  const triple = new Promise(resolve => { third = resolve })
  const timer = setTimeout(finish, timeout)
  function finish() {
    if (closed) return
    clearTimeout(timer)
    closed = true
    second()
    third()
    wake()
  }
  function add(frame) {
    if (closed || frames.some(item => item.time === frame.time)) return false
    frames.push(frame)
    if (frames.length === 2) second()
    if (frames.length === 3) third()
    if (frames.length >= 4) finish()
    return true
  }
  async function* stream() {
    if (frames[0]) yield frames[0]
    await pair
    const best = items => items.reduce((a,b) => a.score >= b.score ? a : b)
    if (frames.length < 2) return
    const next = best(frames.slice(1))
    yield next
    // A slow phone can deliver only three usable frames before the timeout.
    // Read the third as soon as it arrives. A fourth can still confirm a lone hit.
    await triple
    const remaining = frames.slice(1).filter(frame => frame !== next)
    if (!remaining.length) return
    const backup = best(remaining)
    yield backup
    await ready
    const last = frames.slice(1).find(frame => frame !== next && frame !== backup)
    if (last) yield last
  }
  return { frames, ready, add, finish, stream, get closed() { return closed } }
}
