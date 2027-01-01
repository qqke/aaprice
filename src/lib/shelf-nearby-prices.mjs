import { amountPairs, prepareAmountLines } from "./shelf-price-regions.mjs"
import { isTaxPair, parseAmountLine } from "./tax-price.mjs"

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
        // A distant tax pair may also be centred well above or below the JAN.
        // Require two short, aligned rows clear of the human-readable code.
        const centered = [a, b].every(line => line.x >= left && line.x + line.width <= right &&
          Math.abs(line.x + line.width / 2 - left - span / 2) <= span * .22 &&
          Math.abs(line.y + line.height / 2 - y) >= span * .28 + line.height / 2 &&
          line.width >= line.height * 1.35 && line.width <= line.height * 4) &&
          Math.abs(a.y - b.y) <= h * 2.2
        if ((!beside && !centered) || h < span * .04 || Math.min(a.height, b.height) < h * .72 ||
            overlap < .5 * Math.min(a.width, b.width) || Math.abs(a.y - b.y) < h * .85) continue
      }
      const gapX = Math.max(a.x - b.x - b.width, b.x - a.x - a.width)
      const gapY = Math.max(a.y - b.y - b.height, b.y - a.y - a.height)
      // A second price row may have a wider gap for tax/unit text. Include
      // both amounts in conflict detection only when their baselines agree.
      const sameRow = Math.min(a.height, b.height) >= span * .12 &&
        Math.abs((a.y + a.height) - (b.y + b.height)) <= h * .2
      if (gapX > h * (sameRow ? 2.5 : 1.6) || gapY > h * 1.8 || (gapX > 0 && gapY > 0)) continue
      if (Math.min(a.x, b.x) < right && Math.max(a.x + a.width, b.x + b.width) > left &&
          Math.min(a.y, b.y) < y && Math.max(a.y + a.height, b.y + b.height) > y) continue
      pairs.push([a, b])
    }
  }
  return pairs
}

export function matchNearbyPrices(pairs, readings, evidence) {
  const matches = new Set()
  for (const [a, b] of pairs) {
    const first = readings.get(a), second = readings.get(b)
    if (!first || !second || Math.min(first.confidence, second.confidence) < 60) continue
    const net = Math.min(first.value, second.value), gross = Math.max(first.value, second.value)
    if (net >= 30 && isTaxPair(net, gross)) matches.add(gross)
  }
  if (matches.size > 1) {
    if (evidence) evidence.alternatives = Array.from(matches, String)
    return null
  }
  return matches.size ? String([...matches][0]) : ""
}

// Read only the candidate numbers in one worker call. Each crop has a separate
// slot so a skipped or wrapped line can't shift all subsequent readings.
export async function readNearbyPrices(worker, canvas, barcode, guide, evidence) {
  const lines = prepareAmountLines(canvas)
  const first = await readPairs(worker, canvas, barcode, guide, lines, true, evidence)
  if (first.price === null) return null
  let normal = first.price
  if (!normal) {
    const second = await readPairs(worker, canvas, barcode, guide, lines, false, evidence)
    if (second.price === null) return null
    normal = second.price || (first.pair && second.pair && recoverPricePair(first.pair, second.pair)) || ""
  }
  if (!lines.darkPanel?.()) return normal
  // A promotional panel can sit beside a regular offer. Check both polarities
  // independently so unrelated numbers cannot form a tax pair.
  const reversed = await readPairs(worker, canvas, barcode, guide, lines, true, evidence, true)
  if (reversed.price === null) return null
  if (normal && reversed.price && normal !== reversed.price) {
    if (evidence) evidence.alternatives = [normal, reversed.price]
    return null
  }
  return normal || reversed.price
}

// One unambiguous pair in both passes of THIS frame. Both crops must
// still cover the same printed numbers, even if their score order changed.
function sameCrop(a, b) {
  const dx = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const dy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return dx >= .85 * Math.max(a.width, b.width) && dy >= .8 * Math.max(a.height, b.height)
}

function recoverPricePair(first, second) {
  if (first.filter(item => item.read).length !== 1 || second.filter(item => item.read).length !== 1) return ""
  const values = []
  for (const { crop, read } of first) {
    const matches = second.filter(item => sameCrop(crop, item.crop))
    if (matches.length !== 1) return ""
    const other = matches[0].read
    // A rejected/duplicate line (null) is different from a missing line.
    if (read === null || other === null || (read && other)) return ""
    const hit = read ?? other
    if (!hit?.value || hit.confidence < 75) return ""
    values.push(hit.value)
  }
  const net = Math.min(...values), gross = Math.max(...values)
  return net >= 30 && isTaxPair(net, gross) ? String(gross) : ""
}

// A reflection often washes out only the middle of a number. Recover
// local contrast independently per OCR slot, without amplifying blank paper.
function reduceGlare(pixels, width, slot) {
  const data = pixels.data
  const row = width * 4
  const darkest = new Uint8Array(width)
  for (let start = 0; start < data.length; start += slot * row) {
    darkest.fill(255)
    for (let y = start; y < start + slot * row; y += row) {
      for (let x = 0, i = y; x < width; x++, i += 4) {
        const gray = (data[i] + 2 * data[i + 1] + data[i + 2]) >> 2
        if (gray < darkest[x]) darkest[x] = gray
      }
    }
    for (let x = 0; x < width; x++) {
      let ink = darkest[x]
      for (let j = Math.max(0, x - 4); j <= Math.min(width - 1, x + 4); j++) ink = Math.min(ink, darkest[j])
      if (ink < 85 || ink > 225) continue
      const gain = Math.min(4, 210 / (255 - ink))
      for (let i = start + 4 * x; i < start + slot * row; i += row) {
        const gray = (data[i] + 2 * data[i + 1] + data[i + 2]) >> 2
        data[i] = data[i + 1] = data[i + 2] = 255 - (255 - gray) * gain
      }
    }
  }
}

// In dim light the white padding can dominate Tesseract's threshold.
// Estimate ink and paper inside each actual crop, never across price rows.
function normalizeExposure({ data }, stride, x, y, width, height) {
  const histogram = new Uint32Array(256)
  const end = (y + height) * stride
  for (let row = y * stride; row < end; row += stride) {
    for (let i = (row + x) * 4, stop = i + width * 4; i < stop; i += 4) {
      histogram[(data[i] + 2 * data[i + 1] + data[i + 2]) >> 2]++
    }
  }
  let low = 0, high = 255, dark = 0, light = 0
  const tail = width * height * .05
  while (low < 255 && (dark += histogram[low]) < tail) low++
  while (high > 0 && (light += histogram[high]) < tail) high--
  if (high - low < 18 || (high > 220 && low < 140)) return
  const gain = 255 / (high - low)
  for (let row = y * stride; row < end; row += stride) {
    for (let i = (row + x) * 4, stop = i + width * 4; i < stop; i += 4) {
      const gray = (data[i] + 2 * data[i + 1] + data[i + 2]) / 4
      data[i] = data[i + 1] = data[i + 2] = (gray - low) * gain
    }
  }
}

// Restore gaps between digits connected by horizontal camera motion.
// Use only the failed read's second pass, after scaling to a known height.
function sharpenJoined(data, width, slot, index) {
  const row = new Uint8Array(width)
  for (let y = index * slot; y < (index + 1) * slot; y++) {
    const offset = 4 * y * width
    for (let x = 0; x < width; x++) row[x] = data[offset + 4 * x + 1]
    for (let x = 5; x < width - 5; x++) {
      const i = offset + 4 * x
      data[i] = data[i + 1] = data[i + 2] = 2 * row[x] - (row[x - 5] + row[x + 5]) / 2
    }
  }
}

async function readPairs(worker, canvas, barcode, guide, findLines, separate, evidence, inverted = false) {
  // The context outside the guide can contain larger numbers on adjacent tags.
  // Apply the shortlist limit only to lines actually inside the guide.
  const lines = findLines({ limit: Infinity, separate, deskew: true, inverted })
    .filter(line => !guide || (line.x >= guide.x * canvas.width && line.y >= guide.y * canvas.height &&
      line.x + line.width <= (guide.x + guide.width) * canvas.width &&
      line.y + line.height <= (guide.y + guide.height) * canvas.height))
    .slice(0, 10)
  let pairs = nearbyPricePairs(lines, canvas.width, canvas.height, barcode)
  // Keep smaller competing offers when they fit in the same OCR sheet.
  // Only prune fine print when the sheet would otherwise overflow.
  if (separate && new Set(pairs.flat()).size > 6) {
    const span = barcode.width * canvas.width
    const aligned = amountPairs(lines, span).filter(([large, small]) =>
      large.height >= span * .28 && small.height >= span * .13 &&
      pairs.some(pair => pair.includes(large) && pair.includes(small)))
    // Keep competing groups of comparable size so disagreement still blocks auto-fill.
    if (aligned.length) {
      const minHeight = Math.min(...aligned.map(([, small]) => small.height)) * .75
      pairs = pairs.filter(([a, b]) => Math.min(a.height, b.height) >= minHeight)
    }
  }
  const candidates = [...new Set(pairs.flat())]
  if (!pairs.length || candidates.length > 6) return { price: "" }
  // Downsampling can join two small digits into a single wide shape.
  // Recover the ends of the line from the original, staying inside the guide
  // and on the same side of the barcode. Keep the original keys for pairing.
  const crops = candidates.map(line => {
    if (line.height >= barcode.width * canvas.width * .07 ||
        (line.x < (barcode.x + barcode.width) * canvas.width && line.x + line.width > barcode.x * canvas.width)) return line
    const pad = line.height * (separate ? .22 : 1.9)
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
  const slot = separate ? 70 : 88
  const size = separate ? 40 : 52
  sheet.width = 20 + Math.ceil(Math.max(...crops.map(line => line.width * Math.min(4, size / line.height))))
  sheet.height = slot * candidates.length
  try {
    const context = sheet.getContext("2d", { alpha: false, willReadFrequently: true })
    context.fillStyle = inverted ? "black" : "white"
    context.fillRect(0, 0, sheet.width, sheet.height)
    crops.forEach((line, index) => {
      const scale = Math.min(4, size / line.height)
      const width = Math.round(line.width * scale)
      const x = separate ? Math.floor((sheet.width - width) / 2) : 10
      if (line.angle) {
        // Rotate only the price crop. Never extend the source into adjacent labels.
        context.save()
        context.translate(x + width / 2, index * slot + slot / 2)
        context.beginPath()
        context.rect(-sheet.width, -size / 2, sheet.width * 2, size)
        context.clip()
        context.rotate(-line.angle)
        const height = line.height * scale
        context.drawImage(canvas, line.x, line.y, line.width, line.height,
          -width / 2, -height / 2, width, height)
        context.restore()
      } else {
        context.drawImage(canvas, line.x, line.y, line.width, line.height,
          x, index * slot + (slot - size) / 2, width, Math.round(line.height * scale))
      }
    })
    const pixels = context.getImageData(0, 0, sheet.width, sheet.height)
    if (separate) {
      const rgba = pixels.data
      for (let i = 0; i < rgba.length; i += 4) {
        const gray = (rgba[i] + 2 * rgba[i + 1] + rgba[i + 2]) / 4
        rgba[i] = rgba[i + 1] = rgba[i + 2] = ((inverted ? 255 - gray : gray) - 140) * 2 + 128
      }
    } else {
      crops.forEach((line, i) => {
        if (line.angle) return
        const scale = Math.min(4, size / line.height)
        normalizeExposure(pixels, sheet.width, 10, i * slot + (slot - size) / 2,
          Math.round(line.width * scale), Math.round(line.height * scale))
      })
      reduceGlare(pixels, sheet.width, slot)
      candidates.forEach((line, i) => {
        if (line.joined) sharpenJoined(pixels.data, sheet.width, slot, i)
      })
    }
    context.putImageData(pixels, 0, 0)
    const { data } = await worker.recognize(sheet, { tessedit_pageseg_mode: "6" }, { blocks: true, text: true })
    const readings = new Map()
    for (const block of data.blocks || []) for (const paragraph of block.paragraphs) for (const line of paragraph.lines) {
      const index = Math.floor(line.bbox.y0 / slot)
      const region = candidates[index]
      if (!region || line.bbox.y1 > (index + 1) * slot) continue
      const value = parseAmountLine(line.text)
      if (readings.has(region) || !value) {
        readings.set(region, null)
        continue
      }
      readings.set(region, { value, confidence: line.confidence || 0 })
    }
    const price = matchNearbyPrices(pairs, readings, evidence)
    if (price !== "" || pairs.length !== 1) return { price }
    const pair = candidates.map((line, i) => ({ crop: crops[i], read: readings.get(line) }))
    return { price, pair }
  } finally { sheet.width = sheet.height = 0 }
}
