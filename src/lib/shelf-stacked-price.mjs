import { amountPairs, findShelfAmountLines, makeAmountLineImage } from "./shelf-price-regions.mjs"
import { findMatchingGrossAmounts, isTaxPair, parseYenToken } from "./tax-price.mjs"

// Printed red base price with a smaller black tax-inclusive line underneath.
// Regions are expressed in the frame passed to OCR, not in screen coordinates.
function crop(source, x, y, width, height, maxScale = 1) {
  if (!source?.width || !source?.height || width <= 0 || height <= 0) return
  const left = Math.max(0, Math.floor(x)), top = Math.max(0, Math.floor(y))
  const w = Math.min(source.width, Math.ceil(x + width)) - left
  const h = Math.min(source.height, Math.ceil(y + height)) - top
  if (w < 4 || h < 4) return
  const out = document.createElement("canvas")
  const scale = Math.min(maxScale, 800 / w, 480 / h)
  out.width = Math.max(1, Math.round(w * scale)); out.height = Math.max(1, Math.round(h * scale))
  out.getContext("2d", { alpha: false }).drawImage(source, left, top, w, h, 0, 0, out.width, out.height)
  return { out, left, top, sx: w / out.width, sy: h / out.height }
}

function red(pixel, i) {
  return pixel[i] - pixel[i + 1] > Math.max(21, pixel[i] * 0.14) && pixel[i] - pixel[i + 2] > 20 && pixel[i] - pixel[i + 1] > 2.1 * (pixel[i + 1] - pixel[i + 2])
}

function runs(counts, minCount, gap) {
  const spans = []
  let start = -1, last = -1
  for (let i = 0; i <= counts.length; i++) {
    if (i < counts.length && counts[i] >= minCount) {
      if (start < 0) start = i
      last = i
    } else if (start >= 0 && (i - last > gap || i === counts.length)) {
      spans.push([start, last + 1])
      start = -1
    }
  }
  return spans
}

function redPriceBands(source, area) {
  if (!area || area[2] <= 0 || area[3] <= 0) return []
  const frame = crop(source, ...area, Math.min(1, 520 / area[2]))
  if (!frame) return []
  const { out, left, top, sx, sy } = frame
  const w = out.width, h = out.height
  const data = out.getContext("2d").getImageData(0, 0, w, h).data
  out.width = out.height = 0
  const row = new Uint16Array(h)
  for (let i = 0; i < w * h; i++) if (red(data, i * 4)) row[Math.floor(i / w)]++
  const bands = []
  for (const [y1, y2] of runs(row, Math.max(3, w * 0.012), 1)) {
    const height = y2 - y1
    if (height < 4) continue
    const col = new Uint16Array(w)
    for (let y = y1; y < y2; y++) for (let x = 0; x < w; x++) if (red(data, (y * w + x) * 4)) col[x]++
    for (const [x1, x2] of runs(col, 1, Math.max(3, height * 0.42))) {
      const width = x2 - x1
      if (width < height * 1.6 || width > height * 10 || width < 12) continue
      bands.push({ x: left + x1 * sx, y: top + y1 * sy, w: width * sx, h: height * sy })
    }
  }
  return bands.sort((a, b) => b.w * b.h - a.w * a.h)
}

function numericTokens(text) {
  return Array.from(
    String(text || "").normalize("NFKC").replace(/(\d)\.(?=\d{3}(?!\d))/g, "$1,").matchAll(/(?<![\d.,])(?:\d{1,3}(?:,\d{3})+|\d{1,6})(?!\d|[.,]\d)/g),
    (m) => parseYenToken(m[0]),
  ).filter(Boolean)
}

// A lower amount must be independently read and agree with a printed base price.
export function printedGross(baseText, lowerText) {
  const matches = new Set(findMatchingGrossAmounts(numericTokens(baseText), numericTokens(lowerText)))
  return matches.size === 1 ? String([...matches][0]) : ""
}

// Some labels print a large net amount and a smaller gross amount side by side.
// Restrict OCR to the price area beside the detected JAN: reading the whole
// frame also picks up the JAN, weights and neighbouring products.
export function adjacentGrossFromText(text) {
  const amounts = [...new Set(numericTokens(text).filter(value => value >= 50))]
  if (amounts.length !== 2) return ""
  const [net, gross] = amounts.sort((a, b) => a - b)
  return printedGross(String(net), String(gross))
}

export function pricePairAboveBarcode(baseText, grossText) {
  const bases = [...new Set(numericTokens(baseText).filter(value => value >= 100))]
  const grosses = [...new Set(numericTokens(grossText).filter(value => value >= 100))]
  const matches = new Set(findMatchingGrossAmounts(bases, grosses))
  return matches.size === 1 ? String([...matches][0]) : ""
}

// Search the label, not the merchandise below the barcode. Keep the
// original pixel grid for digit grouping, especially on narrow strokes.
export async function readLabelPair(worker, source, barcode, leftLimit = 0, rightLimit = 1) {
  if (!barcode?.width) return ""
  const span = barcode.width * source.width
  const center = (barcode.x + barcode.width / 2) * source.width
  const bottom = Math.round(barcode.y * source.height)
  const top = Math.max(0, Math.round(bottom - 1.75 * span))
  const left = Math.max(Math.ceil(leftLimit * source.width), Math.round(center - 1.3 * span))
  const right = Math.min(Math.floor(rightLimit * source.width), Math.round(center + 1.3 * span))
  if (span < 60 || bottom - top < 50 || right - left < span * .8) return ""
  const region = document.createElement("canvas")
  region.width = right - left
  region.height = bottom - top
  const reads = new Map()
  async function amount(line) {
    if (reads.has(line)) return reads.get(line)
    const digits = makeAmountLineImage(region, line)
    try {
      const { data } = await worker.recognize(digits, { tessedit_pageseg_mode: "7" })
      const text = data.text.trim().replace(/[.,]$/, "")
      const value = data.confidence >= 65 && /^(?:\d{2,6}|\d{1,3}[,. ]\d{3})$/.test(text)
        ? parseYenToken(text.replace(" ", "")) : 0
      reads.set(line, value)
      return value
    } finally { digits.width = digits.height = 0 }
  }
  try {
    region.getContext("2d").drawImage(source, -left, -top)
    const lines = findShelfAmountLines(region, { paired: true })
      .filter(line => line.y + line.height < region.height - span * .1)
    const pairs = amountPairs(lines, span)
    // An ambiguous label must not fall through to a looser whole-image guess.
    if (pairs.length > 2) return null
    const matches = new Set()
    for (const [large, small] of pairs) {
      const net = await amount(large)
      if (!net) continue
      const gross = await amount(small)
      if (isTaxPair(net, gross)) matches.add(gross)
    }
    if (matches.size > 1) return null
    return matches.size ? String([...matches][0]) : ""
  } finally { region.width = region.height = 0 }
}

// In multi-label photos the printed JAN is at the bottom, below BOTH prices.
// Bound the crop by its own barcode and neighbouring labels before reading.
export async function readPriceAboveBarcode(worker, source, barcode, leftLimit = 0, rightLimit = 1) {
  if (!barcode?.width || !source?.width || !source?.height) return ""
  const span = barcode.width * source.width
  const center = (barcode.x + barcode.width / 2) * source.width
  const left = Math.max(leftLimit * source.width, center - 1.55 * span)
  const right = Math.min(rightLimit * source.width, center + .8 * span)
  const top = Math.max(0, barcode.y * source.height - 1.85 * span)
  const bottom = Math.min(source.height, barcode.y * source.height - .13 * span)
  if (span < 45 || right - left < span * .75 || bottom - top < 60) return ""
  const region = crop(source, left, top, right - left, bottom - top, Math.min(2, 750 / (right - left)))
  if (!region) return ""
  try {
    const { out } = region
    const upper = crop(out, 0, out.height * .24, out.width, out.height * .49, 1.5)
    const lower = crop(out, 0, out.height * .7, out.width, out.height * .3, 1.5)
    try {
      if (!upper || !lower) return ""
      const base = await worker.recognize(upper.out, { tessedit_pageseg_mode: "11" })
      const gross = await worker.recognize(lower.out, { tessedit_pageseg_mode: "11" })
      if (gross.data.confidence < 55 || !numericTokens(gross.data.text).length) return ""
      const paired = base.data.confidence >= 55 && pricePairAboveBarcode(base.data.text, gross.data.text)
      if (paired) return paired
      for (const line of findShelfAmountLines(upper.out).slice(0, 3)) {
        const digits = makeAmountLineImage(upper.out, line)
        try {
          const read = await worker.recognize(digits, { tessedit_pageseg_mode: "7" })
          const result = read.data.confidence >= 55 && pricePairAboveBarcode(read.data.text, gross.data.text)
          if (result) return result
        } finally { digits.width = digits.height = 0 }
      }
      return ""
    } finally {
      if (upper) upper.out.width = upper.out.height = 0
      if (lower) lower.out.width = lower.out.height = 0
    }
  } finally { region.out.width = region.out.height = 0 }
}

export async function readSideBySideShelfPrice(worker, source, barcode) {
  if (!barcode?.width || !source?.width || !source?.height) return ""
  const span = barcode.width * source.width
  const left = Math.max(0, Math.floor((barcode.x + barcode.width) * source.width - span * .04))
  const top = Math.max(0, Math.floor(barcode.y * source.height - span * .45))
  const bottom = Math.min(source.height, Math.ceil(barcode.y * source.height + span * .5))
  if (span < 45 || source.width - left < span * .8 || bottom - top < 25) return ""
  const region = crop(source, left, top, source.width - left, bottom - top, Math.min(2, 700 / (source.width - left)))
  if (!region) return ""
  try {
    const { data } = await worker.recognize(region.out, { tessedit_pageseg_mode: "11" })
    const whole = data.confidence >= 65 && adjacentGrossFromText(data.text)
    if (whole) return whole
    const amounts = []
    for (const line of findShelfAmountLines(region.out)) {
      const image = makeAmountLineImage(region.out, line)
      try {
        const result = await worker.recognize(image, { tessedit_pageseg_mode: "7" })
        const value = numericTokens(result.data.text.replace(/[.,]\s*$/, ""))
        if (value.length === 1 && value[0] >= 50 && result.data.confidence >= 50) amounts.push(value[0])
      } finally { image.width = image.height = 0 }
    }
    return adjacentGrossFromText(amounts.join("\n"))
  } finally { region.out.width = region.out.height = 0 }
}

// 税込 and 円 are often set in smaller type on the same baseline. The
// tops of the large digits locate their horizontal extent independently of their value.
function tallDigitSpan(line) {
  const { width: w, height: h } = line
  if (w < 4 || h < 4) return
  const pixels = line.getContext("2d").getImageData(0, 0, w, h).data
  const row = new Uint16Array(h)
  const dark = (i) => (pixels[i] * 3 + pixels[i + 1] * 6 + pixels[i + 2]) / 10 < 130
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (dark((y * w + x) * 4)) row[y]++
  const rows = runs(row, Math.max(2, w * .025), 2).sort((a, b) => b[1] - b[0] - (a[1] - a[0]))
  if (!rows.length) return
  const [top, bottom] = rows[0], height = bottom - top
  let left = w, right = -1
  for (let y = top; y < top + height * .15; y++) {
    for (let x = 0; x < w; x++) if (dark((y * w + x) * 4)) {
      left = Math.min(left, x); right = Math.max(right, x)
    }
  }
  const col = new Uint16Array(w)
  for (let yy = top; yy < bottom; yy++) for (let x = 0; x < w; x++) if (dark((yy * w + x) * 4)) col[x]++
  while (left > 0 && col[left - 1]) left--
  while (right + 1 < w && col[right + 1]) right++
  const pad = 3
  if (left - pad <= 10 && right + pad >= w - 10) return
  if (right - left < height * 1.2) return
  return crop(line, left - pad, top - 4, right - left + 2 * pad + 1, height + 8)?.out
}

async function readPricePair(worker, upper, lower) {
  const line = findShelfAmountLines(lower)[0]
  if (!line) return ""
  const digits = makeAmountLineImage(lower, line)
  const tall = tallDigitSpan(digits)
  const gross = tall || digits
  try { return await recognizeAmountPair(worker, upper, gross) }
  finally {
    digits.width = digits.height = 0
    if (tall) tall.width = tall.height = 0
  }
}

async function recognizeAmountPair(worker, upper, gross, single = false) {
  const pair = document.createElement("canvas")
  try {
    const gap = 10
    pair.width = Math.max(upper.width, gross.width) + 2 * gap
    pair.height = upper.height + gross.height + 3 * gap
    const ctx = pair.getContext("2d", { alpha: false })
    ctx.fillStyle = "white"
    ctx.fillRect(0, 0, pair.width, pair.height)
    ctx.drawImage(upper, gap, gap)
    ctx.drawImage(gross, gap, upper.height + 2 * gap)
    const { data } = await worker.recognize(pair, { tessedit_pageseg_mode: "6" }, { blocks: true, text: true })
    const lines = data.blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines)) || []
    // Both readings must come from their own crop, even if OCR wraps a line.
    const split = upper.height + 1.5 * gap
    if (lines.length !== 2 || lines[0].bbox.y1 > split || lines[1].bbox.y0 < split) return ""
    if (single && lines.some(line => numericTokens(line.text).length !== 1)) return ""
    return printedGross(lines[0].text, lines[1].text)
  } finally {
    pair.width = pair.height = 0
  }
}

async function readBand(worker, source, band) {
  const { x, y, w, h } = band
  if (h <= 0 || w <= 0) return ""
  const upper = crop(source, x - h * .14, y - h * .12, w + h * .28, h * 1.24, Math.min(4, 56 / h))
  // Allow both left and right aligned gross amounts. Keep the crop within
  // the width of this price block, including the small inset of printed digits.
  const lower = crop(source, x - h * .32, y + h * .98, w + h * .7, h * 1.55, Math.min(4, 64 / h))
  try {
    if (!upper || !lower) return ""
    const pair = await readPricePair(worker, upper.out, lower.out)
    if (pair) return pair
    const base = await worker.recognize(upper.out, { tessedit_pageseg_mode: "7" })
    if (!numericTokens(base.data.text).length) return ""
    const gross = await worker.recognize(lower.out, { tessedit_pageseg_mode: "7" })
    const matched = printedGross(base.data.text, gross.data.text)
    if (matched) return matched
    // The small stacked 税込 legend can join the digits in single-line OCR.
    for (const line of findShelfAmountLines(lower.out).slice(0, 2)) {
      const digits = makeAmountLineImage(lower.out, line)
      try {
        const separate = await worker.recognize(digits, { tessedit_pageseg_mode: "7" })
        const value = printedGross(base.data.text, separate.data.text)
        if (value) return value
        const tall = tallDigitSpan(digits)
        if (tall) {
          try {
            const read = await worker.recognize(tall, { tessedit_pageseg_mode: "7" })
            const confirmed = printedGross(base.data.text, read.data.text)
            if (confirmed) return confirmed
          } finally { tall.width = tall.height = 0 }
        }
      } finally { digits.width = digits.height = 0 }
    }
    return ""
  } finally {
    if (upper) upper.out.width = upper.out.height = 0
    if (lower) lower.out.width = lower.out.height = 0
  }
}

function bandsBesideBarcode(source, barcode, rightLimit = 1) {
  const { width, height } = source
  if (!width || !height || !barcode?.width) return []
  const span = barcode.width * width, end = (barcode.x + barcode.width) * width
  const x = end - span * .08, w = Math.min(span * 1.12, rightLimit * width - x)
  return w > 0 ? redPriceBands(source, [x, barcode.y * height - span * .48, w, span * .92]) : []
}

export async function readAdjacentShelfPrice(worker, source, barcode, rightLimit) {
  const bands = bandsBesideBarcode(source, barcode, rightLimit)
  return bands.length === 1 ? readBand(worker, source, bands[0]) : ""
}

export async function readStackedShelfPrice(worker, source, barcode) {
  const { width, height } = source
  if (!width || !height) return { price: "", ambiguous: false }
  if (barcode) {
    const bands = bandsBesideBarcode(source, barcode)
    if (bands.length === 1) {
      const price = await readBand(worker, source, bands[0])
      if (price) return { price, ambiguous: false }
      if (barcode.width < .25) return { price: "", ambiguous: true }
    }
  }
  // A horizontal cut through a price can split its digits into unrelated bands.
  const bands = redPriceBands(source, [0, 0, width, height])
  // Several price blocks on the same shelf: global OCR could select a neighbour.
  if (bands.length > 1 && bands.some(b => b !== bands[0] &&
      Math.abs(b.x - bands[0].x) > Math.max(b.w, bands[0].w) &&
      Math.abs(b.y - bands[0].y) < 4 * Math.max(b.h, bands[0].h))) return { price: "", ambiguous: true }
  if (bands.length === 1) return { price: await readBand(worker, source, bands[0]), ambiguous: false }
  return { price: "", ambiguous: false }
}
// Locate black numerals by ink projection, not by the absolute photo dimensions.
// A gap across a row can be glare from a transparent shelf rail.
function blackAmount(source, barcode, bounds, limits) {
  const span = barcode.width * source.width
  const cx = (barcode.x + barcode.width / 2) * source.width
  const cy = barcode.y * source.height
  const [x0, y0, x1, y1, minHeight] = bounds
  const left = Math.max(limits[0] * source.width, cx + x0 * span)
  const right = Math.min(limits[1] * source.width, cx + x1 * span)
  const region = crop(source, left, cy + y0 * span, right - left, (y1 - y0) * span)
  if (!region) return
  const { out, sx } = region, w = out.width, h = out.height
  const pixels = out.getContext("2d").getImageData(0, 0, w, h).data
  out.width = out.height = 0
  const unit = span / sx
  const dark = i => pixels[i*4+1] < 135 && pixels[i*4] < 160 && pixels[i*4+2] < 160
  const rows = new Uint16Array(h)
  for (let i = 0; i < w*h; i++) if (dark(i)) rows[Math.floor(i/w)]++
  const bands = runs(rows, w * .16, Math.floor(unit * minHeight * .3))
    .filter(([a,b]) => b-a >= Math.max(10, unit * minHeight))
  if (bands.length !== 1) return
  const [top,bottom] = bands[0], height = bottom - top
  const cols = new Uint16Array(w)
  for (let y=top;y<bottom;y++) for (let x=0;x<w;x++) if (dark(y*w+x)) cols[x]++
  // Ignore narrow shelf borders touching the crop, without stripping interior ones.
  for (const [a,b] of runs(cols, height * .24, 1)) {
    if ((a === 0 || b === w) && b-a < height * .17) cols.fill(0,a,b)
  }
  const groups = runs(cols, height * .24, Math.ceil(height * .25))
    .filter(([a,b]) => b-a >= height * 1.25 && b-a <= height * 4.5)
  if (groups.length !== 1) return
  const [start,end] = groups[0]
  const pad = Math.ceil(height * .05)
  const target = document.createElement("canvas")
  target.width = Math.round((end-start+2*pad)*80/(height+2*pad))+32
  target.height = 112
  const ctx = target.getContext("2d")
  ctx.fillStyle = "white"
  ctx.fillRect(0,0,target.width,112)
  ctx.drawImage(source,region.left+(start-pad)*sx,region.top+(top-pad)*region.sy,
    (end-start+2*pad)*sx,(height+2*pad)*region.sy,16,16,target.width-32,80)
  const image = ctx.getImageData(0,0,target.width,112)
  for (let i=0;i<image.data.length;i+=4) {
    image.data[i]=image.data[i+1]=image.data[i+2]=image.data[i+1]<135 ? 0 : 255
  }
  ctx.putImageData(image,0,0)
  return target
}

export async function readBlackShelfPrice(worker, source, barcode, left=0, right=1) {
  if (!barcode?.width || barcode.width * source.width < 60) return ""
  // Standard: both amounts above JAN. Promotion: net to left, gross below JAN.
  for (const [base, gross] of [
    [[-.98,-1.48,.44,-.67,.36],[-.42,-.64,.4,-.155,.22]],
    [[-2.02,-.04,-.51,.65,.36],[-.2,.42,.35,.66,.11]],
    [[-1.62,-.035,-.45,.49,.28],[-.22,.32,.22,.49,.085]],
  ]) {
    const lower = blackAmount(source,barcode,gross,[left,right])
    if (!lower) continue
    const upper = blackAmount(source,barcode,base,[left,right])
    try {
      if (!upper) continue
      const paired = await recognizeAmountPair(worker, upper, lower, true)
      if (paired) return paired
      const net = await worker.recognize(upper,{tessedit_pageseg_mode:"7"})
      if (numericTokens(net.data.text).length !== 1) continue
      const taxed = await worker.recognize(lower,{tessedit_pageseg_mode:"7"})
      if (numericTokens(taxed.data.text).length !== 1) continue
      const result = printedGross(net.data.text,taxed.data.text)
      if (result) return result
    } finally {
      lower.width = lower.height = 0
      if (upper) upper.width = upper.height = 0
    }
  }
  return ""
}
