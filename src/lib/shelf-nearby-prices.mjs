import { findShelfAmountLines, makeAmountLineImage } from "./shelf-price-regions.mjs"
import { isTaxPair, parseYenToken } from "./tax-price.mjs"

// Look around the JAN in every direction. Exclude the bars and never
// combine groups on opposite sides of a barcode.
export function nearbyPricePairs(lines, width, height, barcode) {
  const span = barcode.width * width
  const left = barcode.x * width, right = left + span, y = barcode.y * height
  const regions = lines.filter(line => {
    const dx = Math.max(0, left - line.x - line.width, line.x - right)
    const dy = Math.abs(line.y + line.height / 2 - y)
    return line.height >= Math.max(8, span * .035) && line.width >= line.height &&
      line.width <= 4.8 * line.height && dx <= span * .95 && dy <= span * 1.8 &&
      (dx > 0 || dy > span * .08 + line.height / 2)
  })
  const pairs = []
  for (const [i, a] of regions.entries()) {
    for (const b of regions.slice(i + 1)) {
      const h = Math.max(a.height, b.height)
      if (Math.min(a.height, b.height) < h * .28) continue
      // Small, equally sized prices printed in a column next to a wide JAN.
      // Exclude fine print under the bars and unrelated diagonal numbers.
      if (h < span * .07) {
        const beside = Math.max(a.x + a.width, b.x + b.width) <= left || Math.min(a.x, b.x) >= right
        const overlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
        if (!beside || h < span * .04 || Math.min(a.height, b.height) < h * .72 ||
            overlap < .5 * Math.min(a.width, b.width) || Math.abs(a.y - b.y) < h * .85) continue
      }
      const gapX = Math.max(a.x - b.x - b.width, b.x - a.x - a.width)
      const gapY = Math.max(a.y - b.y - b.height, b.y - a.y - a.height)
      if (gapX > h * 1.6 || gapY > h * 1.8 || (gapX > 0 && gapY > 0)) continue
      if (Math.min(a.x, b.x) < right && Math.max(a.x + a.width, b.x + b.width) > left &&
          Math.min(a.y, b.y) < y && Math.max(a.y + a.height, b.y + b.height) > y) continue
      pairs.push([a, b])
    }
  }
  return pairs
}

export function matchNearbyPrices(pairs, readings) {
  const matches = new Set()
  for (const [a, b] of pairs) {
    const first = readings.get(a), second = readings.get(b)
    if (!first || !second || Math.min(first.confidence, second.confidence) < 60) continue
    const net = Math.min(first.value, second.value), gross = Math.max(first.value, second.value)
    if (net >= 30 && isTaxPair(net, gross)) matches.add(gross)
  }
  if (matches.size > 1) return null
  return matches.size ? String([...matches][0]) : ""
}

// Read only the candidate numbers in one worker call. Each crop has a separate
// slot so a skipped or wrapped line can't shift all subsequent readings.
export async function readNearbyPrices(worker, canvas, barcode, guide) {
  const lines = findShelfAmountLines(canvas, { limit: 10 })
    .filter(line => !guide || (line.x >= guide.x * canvas.width && line.y >= guide.y * canvas.height &&
      line.x + line.width <= (guide.x + guide.width) * canvas.width &&
      line.y + line.height <= (guide.y + guide.height) * canvas.height))
  const pairs = nearbyPricePairs(lines, canvas.width, canvas.height, barcode)
  const candidates = [...new Set(pairs.flat())]
  if (!pairs.length || candidates.length > 6) return ""
  // Downsampling can join two small digits into a single wide shape.
  // Recover the ends of the line from the original, staying inside the guide
  // and on the same side of the barcode. Keep the original keys for pairing.
  const crops = candidates.map(line => {
    if (line.height >= barcode.width * canvas.width * .07 ||
        (line.x < (barcode.x + barcode.width) * canvas.width && line.x + line.width > barcode.x * canvas.width)) return line
    const pad = line.height * 1.9
    const left = line.x < barcode.x * canvas.width
    const x = Math.max(line.x - pad, (guide?.x ?? 0) * canvas.width,
      left ? 0 : (barcode.x + barcode.width) * canvas.width)
    const right = Math.min(line.x + line.width + pad, guide ? (guide.x + guide.width) * canvas.width : canvas.width,
      left ? barcode.x * canvas.width : canvas.width)
    const y = Math.max(line.y - 1, (guide?.y ?? 0) * canvas.height)
    const bottom = Math.min(line.y + line.height + 1, guide ? (guide.y + guide.height) * canvas.height : canvas.height)
    return { x, y, width: right - x, height: bottom - y }
  })
  const sheet = document.createElement("canvas")
  const slot = 88
  sheet.width = 20 + Math.ceil(Math.max(...crops.map(line => line.width * Math.min(4, 52 / line.height))))
  sheet.height = slot * candidates.length
  try {
    const context = sheet.getContext("2d", { alpha: false })
    context.fillStyle = "white"
    context.fillRect(0, 0, sheet.width, sheet.height)
    crops.forEach((line, index) => {
      const crop = makeAmountLineImage(canvas, line)
      context.drawImage(crop, 0, index * slot + 8)
      crop.width = crop.height = 0
    })
    const { data } = await worker.recognize(sheet, { tessedit_pageseg_mode: "6" }, { blocks: true, text: true })
    const readings = new Map()
    for (const block of data.blocks || []) for (const paragraph of block.paragraphs) for (const line of paragraph.lines) {
      const index = Math.floor(line.bbox.y0 / slot)
      const region = candidates[index]
      if (!region || line.bbox.y1 > (index + 1) * slot) continue
      const token = line.text.trim().replace(/[.,]$/, "")
      if (readings.has(region) || !/^(?:\d{2,6}|\d{1,3}[,. ]\d{3})$/.test(token)) {
        readings.set(region, null)
        continue
      }
      readings.set(region, { value: parseYenToken(token.replace(" ", "")), confidence: line.confidence || 0 })
    }
    return matchNearbyPrices(pairs, readings)
  } finally { sheet.width = sheet.height = 0 }
}
