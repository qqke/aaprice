import { printedJanCandidates, matchesPrintedBars } from "./printed-jan.mjs"
import { recognizeShelfPrice } from "./admin-shelf-ocr.mjs"
import { makeShelfPriceImage } from "./admin-shelf-scan.mjs"
import { logDiagnostic } from "./logger.mjs"

import { findPhotoBarcodes } from "./shelf-barcodes.mjs"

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
  const frame = boxes.length > 1 ? source : makeShelfPriceImage(source)
  let ocrFailed = false
  let workerPromise
  const photoWorker = () => workerPromise ??= getWorker()
  try {
    for (let index = 0; index < Math.max(1, boxes.length); index++) {
      const box = boxes[index]
      if (box) onProgress(index + 1, boxes.length)
      let barcode = box && {
        x: box.left / source.width,
        y: (box.top + box.bottom) / (2 * source.height),
        width: (box.right - box.left) / source.width,
      }
      let code = "", price = ""
      if (boxes.length <= 1) {
        // A worn symbol may be split into several short runs. Give the
        // decoder a chance before trying OCR on printed JAN digits.
        const single = await read(source)
        if (single.multiple) continue
        code = single.code
        barcode = single.barcode || barcode
      }
      if (!code && box) {
        try { code = await readPhotoCode(source, box, read, photoWorker) }
        catch (error) {
          ocrFailed = true
          logDiagnostic("shelf-photo", "warn", "photo_code_read_failed", { index, error })
        }
      }
      const evidence = {}
      try {
        price = await recognizeShelfPrice(await photoWorker(), frame, {
          barcode, evidence, photoBoxes: boxes.length > 1 ? boxes : undefined,
        })
      } catch (error) {
        ocrFailed = true
        logDiagnostic("shelf-photo", "warn", "label_price_read_failed", { index, error })
      }
      if (code || price) {
        const entry = { code, price }
        if (evidence.alternatives) entry.candidates = evidence.alternatives
        entries.push(entry)
        onEntry(entry)
      }
    }
    return { entries, ocrFailed, unreadRegions: Math.max(0, boxes.length - entries.length) }
  } finally {
    if (frame !== source) frame.width = frame.height = 0
  }
}
