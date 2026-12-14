import { loadScanImage } from "./barcode-scanner.mjs"
import { validShelfPrice } from "./admin-shelf-scan.mjs"

// Each observation comes from a distinct camera frame with the same decoded JAN.
export function decidePrice(readings, previous) {
  const valid = readings.filter(r => validShelfPrice(r.price))
  const candidates = [...new Set(valid.map(r => String(r.price)))]
  const [value] = candidates
  const unusual = previous > 0 && (value > previous * 1.5 || value < previous * .6)
  const supported = valid.length >= 2 && valid.some(r => r.layout)
  const price = candidates.length === 1 && supported && !unusual ? value : ""
  const priceMessage = price ? "" : candidates.length > 1 ? "多帧读数不一致" :
    unusual ? "与上次保存价格差异较大" : value ? "请确认价签上的含税价" : "未读到价格，请看图补录"
  return { price, candidates, priceMessage, previous }
}

export function sharpness(source, barcode) {
  const small = document.createElement("canvas")
  small.width = 240
  // Weight the printed amounts instead of sharp stripes on the barcode.
  const height = barcode ? Math.max(source.height * .45, source.height * barcode.y - source.width * barcode.width * .1) : source.height
  small.height = Math.max(2, Math.round(height * 240 / source.width))
  const ctx = small.getContext("2d")
  ctx.drawImage(source, 0, 0, source.width, height, 0, 0, small.width, small.height)
  const pixels = ctx.getImageData(0, 0, small.width, small.height).data
  let score = 0
  const stride = small.width * 4
  for (let i = stride + 5; i < pixels.length; i += 4) {
    if (i % stride === 1) continue
    const edge = 2 * pixels[i] - pixels[i - 4] - pixels[i - stride]
    score += edge * edge
  }
  return score / pixels.length
}

export async function readBurst(frames, read, previous) {
  const readings = []
  const seen = new Set()
  for (const frame of frames) {
    if (seen.has(frame.time)) continue
    seen.add(frame.time)
    try { readings.push(await read(frame)) }
    catch { readings.push({ price: "" }) }
    if (decidePrice(readings, previous).price) break
  }
  return { ...decidePrice(readings, previous), readings }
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
