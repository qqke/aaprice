import { printedJanCandidates, matchesPrintedBars } from "./printed-jan.mjs"
import { readAdjacentShelfPrice, readPriceAboveBarcode } from "./shelf-stacked-price.mjs"
import { recognizeShelfPrice } from "./admin-shelf-ocr.mjs"
import { makeShelfPriceImage } from "./admin-shelf-scan.mjs"
import { logDiagnostic } from "./logger.mjs"

// Horizontal JAN symbols have repeated vertical edges across several adjacent scanlines.
function findPhotoBarcodes(canvas) {
  const { width, height } = canvas
  if (width < 48 || height < 12) return []
  const pixels = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, width, height).data
  const gray = new Uint8Array(width * height)
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = (pixels[p] + 2 * pixels[p + 1] + pixels[p + 2]) >> 2
  const blocks = []
  const step = 8, strip = 5
  for (let y = 1; y + strip < height; y += strip) {
    let left = -1, end = 0
    function finish() {
      if (left < 0 || end - left < 48) return
      const mid = (y + 2) * width
      let peaks = 0, high = gray[mid + left], low = high, rising = true
      for (let x = left + 1; x < end; x++) {
        const value = gray[mid + x]
        if (rising) {
          if (value > high) high = value
          if (value < high - 14) { peaks++; low = value; rising = false }
        } else {
          if (value < low) low = value
          if (value > low + 14) { high = value; rising = true }
        }
      }
      if (peaks < 16 || peaks > 55) return
      const previous = blocks.findLast(b => b.bottom === y &&
        Math.abs(b.left - left) + Math.abs(b.right - end) < (end - left) * .32)
      if (previous) {
        previous.bottom = y + strip
        previous.left = Math.round((previous.left + left) / 2)
        previous.right = Math.round((previous.right + end) / 2)
      } else blocks.push({ left, right: end, top: y, bottom: y + strip })
    }
    for (let x = 1; x + step < width; x += step) {
      let across = 0, down = 0
      for (let yy = y; yy < y + strip; yy++) {
        const row = yy * width + x
        for (let dx = 0; dx < step; dx++) {
          const i = row + dx
          across += Math.abs(gray[i + 1] - gray[i - 1])
          down += Math.abs(gray[i + width] - gray[i - width])
        }
      }
      if (across > Math.max(9 * strip * step, down * 1.8)) {
        if (left < 0) left = x
        end = x + step
      } else if (left >= 0 && x - end >= step) { finish(); left = -1 }
    }
    finish()
  }
  const area = b => (b.bottom - b.top) * (b.right - b.left)
  const regions = blocks.filter(b => {
    const w = b.right - b.left, h = b.bottom - b.top
    return h >= 10 && w >= h * 2 && w <= h * 19
  }).sort((a, b) => area(b) - area(a))
  const distinct = []
  for (const region of regions) {
    const overlaps = distinct.some(b => {
      const w = Math.min(b.right - b.left, region.right - region.left)
      const overlap = Math.min(b.right, region.right) - Math.max(b.left, region.left)
      const verticalGap = Math.max(b.top, region.top) - Math.min(b.bottom, region.bottom)
      return overlap > .55 * w && verticalGap < .1 * (region.right - region.left)
    })
    if (overlaps) continue
    distinct.push(region)
    if (distinct.length === 24) break
  }
  return distinct.sort((a, b) => Math.abs(a.top - b.top) < Math.min(a.right - a.left, b.right - b.left) * .4 ? a.left - b.left : a.top - b.top)
}

function photoCrop(source, left, top, width, height, scale = 1) {
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  ctx.fillStyle = "white"
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(source, left, top, width, height, 0, 0, canvas.width, canvas.height)
  return canvas
}

// Fast 1-channel unsharp mask on green channel using clamped row tables (no inner-loop Math.max/min).
function sharpenDigits(canvas) {
  const { width, height } = canvas
  if (width < 1 || height < 1) return
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  const image = ctx.getImageData(0, 0, width, height)
  const data = image.data
  const green = new Uint8Array(width * height)
  for (let i = 0, p = 1; i < green.length; i++, p += 4) green[i] = data[p]
  const rowClamp = (r) => (r < 0 ? 0 : r >= height ? height - 1 : r) * width
  const colClamp = new Int32Array(width + 8)
  for (let i = 0; i < colClamp.length; i++) colClamp[i] = Math.max(0, Math.min(width - 1, i - 4))
  for (let y = 0; y < height; y++) {
    const r0 = rowClamp(y - 4), r1 = y * width, r2 = rowClamp(y + 4)
    for (let x = 0; x < width; x++) {
      const c0 = colClamp[x], c1 = x, c2 = colClamp[x + 8]
      const sum = green[r0 + c0] + green[r0 + c1] + green[r0 + c2]
        + green[r1 + c0] + green[r1 + c1] + green[r1 + c2]
        + green[r2 + c0] + green[r2 + c1] + green[r2 + c2]
      const v = green[r1 + x]
      const out = 128 + (v - 133) * 2 + (v - sum / 9) * 4
      const p = (r1 + x) * 4
      data[p] = data[p + 1] = data[p + 2] = out
    }
  }
  ctx.putImageData(image, 0, 0)
}

async function readPhotoCode(source, box, read, getWorker) {
  const w = box.right - box.left, y = (box.top + box.bottom) / 2
  const bars = photoCrop(source, box.left - w * .08, y - w * .13, w * 1.16, w * .26, Math.min(3, 900 / w))
  try {
    const result = await read(bars)
    if (result.code) return result.code
    if (result.multiple) return ""
  } finally { bars.width = bars.height = 0 }

  const worker = await getWorker(), reads = [], checked = new Map()
  for (const [inset, offset, height, sharpen] of [[.10,.012,.13,false],[.10,.025,.12,true],[.02,-.01,.17,false]]) {
    const digits = photoCrop(source, box.left + w * inset, box.bottom + w * offset, w * (1 - 2 * inset), w * height, Math.min(4, 960 / w))
    try {
      if (sharpen) sharpenDigits(digits)
      const result = await worker.recognize(digits, { tessedit_pageseg_mode: "7" })
      reads.push(result.data.text)
    } finally { digits.width = digits.height = 0 }
    for (const candidate of printedJanCandidates(reads)) {
      if (!checked.has(candidate)) checked.set(candidate, matchesPrintedBars(source, box, candidate))
    }
    const matches = [...checked].filter(([, confirmed]) => confirmed)
    if (matches.length === 1) return matches[0][0]
    if (matches.length > 1) break
  }
  return ""
}

export async function readShelfPhoto(source, read, getWorker, onProgress = () => {}, onEntry = () => {}) {
  if (!source?.width || !source?.height) return { entries: [], ocrFailed: false, unreadRegions: 0 }
  const boxes = findPhotoBarcodes(source)
  const entries = []
  const frame = makeShelfPriceImage(source)
  let ocrFailed = false
  let workerPromise
  const photoWorker = () => workerPromise ??= getWorker()
  try {
    for (const [index, box] of boxes.entries()) {
      onProgress(index + 1, boxes.length)
      const barcode = { x: box.left / source.width, y: (box.top + box.bottom) / (2 * source.height), width: (box.right - box.left) / source.width }
      const next = boxes.filter(b => b.left >= box.right && Math.max(b.top, box.top) < Math.min(b.bottom, box.bottom)).map(b => b.left / source.width)
      const center = (box.left + box.right) / 2
      const leftLimit = Math.max(0, ...boxes.filter(b => b.right <= box.left).map(b => ((b.left + b.right) / 2 + center) / (2 * source.width)))
      const rightBoundary = Math.min(1, ...boxes.filter(b => b.left >= box.right).map(b => ((b.left + b.right) / 2 + center) / (2 * source.width)))
      let code = "", price = ""
      try { code = await readPhotoCode(source, box, read, photoWorker) }
      catch (error) {
        ocrFailed = true
        logDiagnostic("shelf-photo", "warn", "photo_code_read_failed", { index, error })
      }
      try {
        const worker = await photoWorker()
        price = await readPriceAboveBarcode(worker, source, barcode, leftLimit, rightBoundary)
        const rightLimit = Math.min(1, ...next)
        if (!price) price = await readAdjacentShelfPrice(worker, frame, barcode, rightLimit)
        if (!price && frame.width < source.width) price = await readAdjacentShelfPrice(worker, source, barcode, rightLimit)
      } catch (error) {
        ocrFailed = true
        logDiagnostic("shelf-photo", "warn", "adjacent_price_read_failed", { index, error })
      }
      if (code || price) {
        const entry = { code, price }
        entries.push(entry)
        if (boxes.length > 1) onEntry(entry)
      }
    }
    if (boxes.length <= 1 && (!entries[0]?.code || !entries[0]?.price)) {
      const single = await read(source)
      const row = entries[0] || { code: "", price: "" }
      const conflict = row.code && single.code && row.code !== single.code
      if (!single.multiple && !conflict) {
        row.code ||= single.code
        if (!row.price) {
          try { row.price = await recognizeShelfPrice(await photoWorker(), frame, { barcode: single.barcode }) }
          catch (error) {
            ocrFailed = true
            logDiagnostic("shelf-photo", "warn", "single_label_price_failed", { error })
          }
        }
        if (!entries.length && (row.code || row.price)) entries.push(row)
      }
    }
    if (boxes.length <= 1 && entries.length) onEntry(entries[0])
    return { entries, ocrFailed, unreadRegions: Math.max(0, boxes.length - entries.length) }
  } finally { frame.width = frame.height = 0 }
}
