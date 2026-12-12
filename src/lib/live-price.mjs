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

export function sharpness(source) {
  const small = document.createElement("canvas")
  small.width = 240
  small.height = Math.max(2, Math.round(source.height * 240 / source.width))
  const ctx = small.getContext("2d")
  ctx.drawImage(source, 0, 0, small.width, small.height)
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
