import { findPhotoBarcodes, shelfLabelLimits } from "./shelf-barcodes.mjs"
import { readAdjacentShelfPrice, readBlackShelfPrice, readPriceAboveBarcode, readSideBySideShelfPrice, readStackedShelfPrice } from "./shelf-stacked-price.mjs"
import { preferredShelfPrice } from "./admin-shelf-scan.mjs"
import { findShelfAmountLines, makeAmountLineImage } from "./shelf-price-regions.mjs"
import { appPath } from "./paths.mjs"
import { logDiagnostic } from "./logger.mjs"

export async function createShelfPriceWorker() {
  if (typeof window === "undefined") throw new Error("OCR worker can only start in a browser context")
  const [{ default: Tesseract }, { default: workerPath }] = await Promise.all([
    import("tesseract.js/dist/tesseract.esm.min.js"),
    import("tesseract.js/dist/worker.min.js?url"),
  ])
  let rejectStartup
  const failed = new Promise((_, reject) => { rejectStartup = reject })
  const starting = Tesseract.createWorker("eng", 1, {
    workerPath,
    corePath: new URL(appPath("/ocr/"), window.location.origin).href,
    langPath: new URL(appPath("/ocr/"), window.location.origin).href,
    workerBlobURL: false,
    // Tesseract can report a model-load error without settling createWorker.
    errorHandler: rejectStartup,
  })
  const timeout = setTimeout(() => rejectStartup(new Error("OCR startup timed out")), 30_000)
  let worker
  try {
    worker = await Promise.race([starting, failed])
    await worker.setParameters({
      tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
      tessedit_char_whitelist: "0123456789,. ",
    })
    return worker
  } catch (error) {
    logDiagnostic("ocr", "error", "worker_startup_failed", { error })
    if (worker) await worker.terminate()
    else starting.then((lateWorker) => lateWorker.terminate()).catch(() => {})
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

export async function recognizeShelfPrice(worker, canvas, { priceOnly = false, barcode, evidence, preferred } = {}) {
  if (!worker || !canvas?.width || !canvas?.height) return ""
  if (!priceOnly) {
    // A decoder may return only one JAN even when several tags are visible.
    // Never fall back to a whole-frame price in that case.
    const boxes = !barcode || barcode.width < .4 ? findPhotoBarcodes(canvas) : []
    const anchor = barcode && boxes.find(box => {
      const x = (barcode.x + barcode.width / 2) * canvas.width
      const y = barcode.y * canvas.height
      return x >= box.left && x <= box.right && y >= box.top - 12 && y <= box.bottom + 12
    })
    if (boxes.length > 1 && !anchor) return ""
    const box = anchor || (!barcode && boxes.length === 1 ? boxes[0] : null)
    const detected = box && { x: box.left / canvas.width, width: (box.right-box.left)/canvas.width,
      y: (box.top+box.bottom)/(2*canvas.height) }
    const [left, right] = shelfLabelLimits(boxes, box, canvas.width)
    const anchorPrice = detected || barcode
    const black = await readBlackShelfPrice(worker, canvas, anchorPrice, left, right) ||
      (detected && barcode ? await readBlackShelfPrice(worker, canvas, barcode, left, right) : "")
    if (black) {
      if (evidence) evidence.layout = "black"
      return black
    }
    if (boxes.length > 1) {
      const above = await readPriceAboveBarcode(worker, canvas, anchorPrice, left, right)
      if (above) {
        if (evidence) evidence.layout = "above"
        return above
      }
      const adjacent = await readAdjacentShelfPrice(worker, canvas, anchorPrice, right)
      if (adjacent && evidence) evidence.layout = "stacked"
      return adjacent
    }
    // Extra pixels outside the guide are only safe for barcode-relative reads.
    // Keep broader colour-band and general OCR searches inside the user's frame.
    if (barcode?.guide) {
      const { guide, x, y, width } = barcode
      const inner = document.createElement("canvas")
      inner.width = Math.max(1, Math.round(guide.width * canvas.width))
      inner.height = Math.max(1, Math.round(guide.height * canvas.height))
      try {
        inner.getContext("2d").drawImage(canvas, guide.x * canvas.width, guide.y * canvas.height,
          inner.width, inner.height, 0, 0, inner.width, inner.height)
        return await recognizeShelfPrice(worker, inner, { evidence, preferred, barcode: {
          x: (x - guide.x) / guide.width, y: (y - guide.y) / guide.height, width: width / guide.width,
        } })
      } finally { inner.width = inner.height = 0 }
    }
    const stacked = await readStackedShelfPrice(worker, canvas, barcode)
    if (stacked.price || stacked.ambiguous) {
      if (stacked.price && evidence) evidence.layout = "stacked"
      return stacked.price
    }
    const layouts = { above: readPriceAboveBarcode, adjacent: readSideBySideShelfPrice }
    for (const layout of preferred === "adjacent" ? ["adjacent", "above"] : ["above", "adjacent"]) {
      const price = await layouts[layout](worker, canvas, barcode)
      if (price) {
        if (evidence) evidence.layout = layout
        return price
      }
    }
  }
  const gray = document.createElement("canvas")
  gray.width = canvas.width
  gray.height = canvas.height
  const ctx = gray.getContext("2d", { alpha: false })
  ctx.filter = "grayscale(1) contrast(1.45)"
  ctx.drawImage(canvas, 0, 0)
  try { return await readGeneralPrice(worker, gray, priceOnly) }
  finally { gray.width = gray.height = 0 }
}

async function readGeneralPrice(worker, canvas, priceOnly) {
  const left = Math.floor(canvas.width / 2)
  const right = await worker.recognize(canvas, { rectangle: { left, top: 0, width: canvas.width - left, height: canvas.height } })
  const pair = text => preferredShelfPrice(text, { requireTaxEvidence: true })
  const fast = pair(right.data.text)
  if (fast) return fast

  // A simple single-price label usually needs only two reads, even on a slow phone.
  const onlyRight = right.data.text.trim()
  let full
  if (right.data.confidence >= 80 && /^(?:\d{1,6}|\d{1,3},\d{3})$/.test(onlyRight)) {
    full = await worker.recognize(canvas)
    if (full.data.confidence >= 80 && full.data.text.trim() === onlyRight) return preferredShelfPrice(onlyRight)
    const fullPair = pair(full.data.text)
    if (fullPair) return fullPair
  }

  const amounts = []
  for (const line of findShelfAmountLines(canvas)) {
    const crop = makeAmountLineImage(canvas, line)
    try {
      const { data } = await worker.recognize(crop, { tessedit_pageseg_mode: "7" })
      const text = data.text.trim().replace(/[.,]$/, "").replace(/^(\d{1,3}) (\d{3})$/, "$1$2")
      if (!/^(?:\d{1,6}|\d{1,3},\d{3})$/.test(text)) continue
      const value = preferredShelfPrice(text)
      if (!value) continue
      for (const other of amounts) {
        // Net and gross printed on one label are close together. Don't make
        // a tax pair from two unrelated price labels elsewhere on the shelf.
        const gapX = Math.max(line.x - other.line.x - other.line.width, other.line.x - line.x - line.width)
        const gapY = Math.max(line.y - other.line.y - other.line.height, other.line.y - line.y - line.height)
        const height = Math.max(line.height, other.line.height)
        if (gapX <= height && gapY <= 2 * height && Math.max(data.confidence, other.confidence) >= 60) {
          const gross = pair(other.value + "\n" + value)
          if (gross) return gross
        }
      }
      amounts.push({ value, line, confidence: data.confidence })
    } finally { crop.width = crop.height = 0 }
  }
  const { data } = full || await worker.recognize(canvas)
  const gross = pair(data.text)
  if (gross) return gross

  // Try the smaller line below the prominent amount before trusting a single number.
  const anchor = amounts[0]
  if (anchor) {
    const { line } = anchor
    const x = Math.max(0, line.x - line.width * 0.3)
    const y = Math.min(canvas.height, line.y + line.height * 0.92)
    const width = Math.min(canvas.width - x, line.width * 1.9)
    const height = Math.min(canvas.height - y, line.height * 1.65)
    if (height >= 5 && width >= 5) {
      const below = makeAmountLineImage(canvas, { x, y, width, height })
      try {
        const result = await worker.recognize(below, { tessedit_pageseg_mode: "7" })
        const paired = pair(anchor.value + "\n" + result.data.text)
        if (paired) return paired
      } finally { below.width = below.height = 0 }
    }
  }
  const tokens = text => new Set((text.match(/[\d.,]+/g) || []).map(token => preferredShelfPrice(token)).filter(Boolean))
  const wholeValues = tokens(data.text)
  const rightValues = tokens(right.data.text)
  if (priceOnly && wholeValues.size === 1 && data.confidence >= 75) return [...wholeValues][0]
  // Only accept an unpaired price when the complete label has a single
  // consistent interpretation. Leave ambiguous values editable and empty.
  const credible = amounts.filter(a => a.confidence >= 65).map(a => a.value)
  const observed = new Set([...wholeValues, ...rightValues, ...credible].filter(v => Number(v) >= 10))
  if (observed.size <= 1 && wholeValues.size === 1) {
    const [only] = wholeValues
    if (credible.includes(only) || (data.confidence >= 70 && right.data.confidence >= 70 && rightValues.has(only))) return only
  }
  return ""
}
