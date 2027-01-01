import { tokyoDay } from "./tokyo-day.mjs"
import { rotateScanImage } from "./barcode-scanner.mjs"
import { decodeEanFromCanvas } from "./ean-decoder.mjs"
import { findPhotoBarcodes } from "./shelf-barcodes.mjs"
import { catalogGtin, validGtin } from "./gtin.mjs"
import { logDiagnostic } from "./logger.mjs"
import { findMatchingGrossAmounts, MAX_SHELF_PRICE_YEN, parseYenToken } from "./tax-price.mjs"

export function productCode(value) {
  const input = String(value || "").normalize("NFKC").trim()
  if (catalogGtin(input)) return input
  const gs1 = input.replace(/^\](?:C1|d2|Q3)/, "").match(/^(?:\(01\)|01)(\d{14})(?:$|\(|\x1d|\d{2})/)
  if (gs1) return gs1[1]
  const labelled = input.match(/^(?:JAN|EAN|GTIN|barcode)\s*[:=]\s*(\d{8}|\d{12,14})$/i)
  if (labelled) return labelled[1]
  try {
    const url = new URL(input)
    if (!["https:", "http:"].includes(url.protocol)) return ""
    const code = url.pathname.match(/\/01\/(\d{14})(?:\/|$)/)?.[1]
      || [...url.searchParams].find(([key, val]) => /^(jan|jan_code|gtin|ean|barcode)$/i.test(key) && catalogGtin(val))?.[1]
      || url.pathname.match(/\/(\d{8}|\d{12,14})\/?$/)?.[1]
    return code && catalogGtin(code) ? code : ""
  } catch {
    return ""
  }
}

export function shelfQuoteKey(row) {
  const gtin = catalogGtin(productCode(row?.code))
  return gtin && row?.store?.id ? `${gtin}\0${row.store.id}\0${row.member ? 1 : 0}\0${tokyoDay(row.collectedAt ?? Date.now())}` : ""
}

export function preferredShelfPrice(text, { requireTaxEvidence = false } = {}) {
  const normalized = String(text || "").normalize("NFKC")
    // OCR often appends a dot/comma for 円 or an underline. Keep real decimal and grouping marks.
    .replace(/(\d)[.,](?=\s|$)/g, "$1")
  const amounts = new Set()
  let highestTaxed = 0, highestCurrency = 0, previousEnd = 0
  for (const match of normalized.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d{1,6})(?![\d.,])/g)) {
    const before = normalized.slice(previousEnd, match.index)
    previousEnd = match.index + match[0].length
    const price = parseYenToken(match[1])
    if (!price) continue
    const after = normalized.slice(match.index + match[0].length)
    if (/^\s*(?:%|mg|kg|ml|g\b|錠|粒|個|枚|本入)/i.test(after)) continue
    amounts.add(price)
    if (/税\s*込(?:み|価格)?[ \t:¥(]*$/.test(before) || /^[ \t]*(?:円[ \t]*)?\([ \t]*税\s*込/.test(after)) highestTaxed = Math.max(highestTaxed, price)
    if (/¥[ \t]*$/.test(before) || /^[ \t]*円/.test(after)) highestCurrency = Math.max(highestCurrency, price)
  }
  if (highestTaxed) return String(highestTaxed)
  const numbers = [...amounts]
  const pairs = findMatchingGrossAmounts(numbers, numbers)
  if (pairs.length) return String(pairs.reduce((a, b) => Math.max(a, b)))
  if (requireTaxEvidence) return ""
  if (highestCurrency) return String(highestCurrency)
  return numbers.length ? String(numbers.reduce((a, b) => Math.max(a, b))) : ""
}

export function classifyShelfCodes(values) {
  const matches = new Map()
  for (const value of values) {
    const code = productCode(value)
    if (code) matches.set(catalogGtin(code), code)
  }
  if (matches.size === 1) return { code: [...matches.values()][0], message: "" }
  if (matches.size > 1) return { code: "", message: "框内有多个商品码，请只对准一张价签。" }
  return { code: "", message: values.length
    ? `已读到「${String(values[0]).slice(0, 48)}」，其中没有可用的商品 JAN。请扫包装上的条码。`
    : "尚未读到条码。请靠近一张价签，让黑白条完整入框并等待对焦。" }
}

// Keep the location in normalized frame coordinates so it survives OCR downscaling.
function withBarcodeLocation(values, locations) {
  const result = classifyShelfCodes(values.filter(Boolean))
  if (!result.code) return { ...result, multiple: new Set(values.map(productCode).filter(Boolean).map(catalogGtin)).size > 1 }
  const barcode = locations.get(result.code)
  return barcode ? { ...result, barcode } : result
}

function decodeCanvas(reader, canvas, record) {
  try {
    const result = reader.decodeFromCanvas(canvas)
    const code = result.getText()
    const points = result.getResultPoints?.()
    if (record && points?.length >= 2) {
      const x = points.map(p => p.getX()), y = points.map(p => p.getY())
      record(code, Math.min(...x), Math.max(...x), Math.min(...y), Math.max(...y))
    }
    return code
  } catch (error) {
    if (!["NotFoundException", "ChecksumException", "FormatException"].includes(error?.getKind?.())) throw error
    return ""
  }
}

// Unsharp mask across vertical bars only. Work on the small decoder copy,
// never on the colour frame used for amount detection or review.
function sharpenBars(canvas) {
  const ctx = canvas.getContext("2d")
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const { data } = pixels
  const row = new Uint8Array(canvas.width)
  for (let offset = 0; offset < data.length; offset += 4 * row.length) {
    for (let x = 0; x < row.length; x++) row[x] = data[offset + 4 * x + 1]
    for (let x = 3; x < row.length - 3; x++) {
      const i = offset + 4 * x
      data[i] = data[i+1] = data[i+2] = 2 * row[x] - (row[x-3] + row[x+3]) / 2
    }
  }
  ctx.putImageData(pixels, 0, 0)
}

// Native detectors can return corners in either reading direction.
// Only deskew when the two long edges agree on a modest tilt.
function barcodeSlope(points, width) {
  if (points?.length !== 4 || !(width > 0)) return
  const slopes = []
  for (let i = 0; i < 4; i++) {
    const a = points[i], b = points[(i + 1) % 4]
    const dx = b?.x - a?.x
    if (Math.abs(dx) >= width * .7) slopes.push((b.y - a.y) / dx)
  }
  if (slopes.length !== 2 || Math.abs(slopes[0] - slopes[1]) > .05) return
  const slope = (slopes[0] + slopes[1]) / 2
  if (Math.abs(slope) >= .10 && Math.abs(slope) <= .28) return slope
}

export async function createShelfReader({ live = false } = {}) {
  let detector
  try {
    const supported = await globalThis.BarcodeDetector?.getSupportedFormats()
    const formats = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "qr_code", "itf"].filter((f) => supported?.includes(f))
    if (formats.length) detector = new globalThis.BarcodeDetector({ formats })
  } catch (error) {
    logDiagnostic("shelf-reader", "warn", "barcode_detector_init_failed", { error })
  }
  let readers, center
  let zxingUnavailable = false
  return async (canvas) => {
    if (!canvas) return classifyShelfCodes([])
    let values = []
    const locations = new Map()
    function record(code, x0, x1, y0, y1, slope) {
      if (x1 - x0 < 8 || x1 - x0 < 1.4 * (y1 - y0) || !canvas.width || !canvas.height) return
      const parsed = productCode(code)
      if (!parsed) return
      locations.set(parsed, { x: x0 / canvas.width, width: (x1 - x0) / canvas.width,
        y: (y0 + y1) / (2 * canvas.height), ...(slope ? { slope } : {}) })
    }
    if (detector) {
      try {
        const items = await detector.detect(canvas)
        values = items.map(item => item.rawValue)
        for (const { boundingBox: b, rawValue, format, cornerPoints } of items) {
          if (b && format !== "qr_code") record(rawValue, b.x, b.x + b.width, b.y, b.y + b.height,
            live ? barcodeSlope(cornerPoints, b.width) : undefined)
        }
      } catch (error) {
        logDiagnostic("shelf-reader", "warn", "barcode_detector_failed", { error })
        detector = null
      }
      if (values.some(productCode)) return withBarcodeLocation(values, locations)
    }
    if (!canvas.width || !canvas.height) return withBarcodeLocation(values, locations)
    // ZXing doesn't expose scanline votes. Keep its two-pixel minimum.
    // Our decoder verifies narrower symbols using three interpolated rows.
    const readableEan = (code, span) => !live || !/^\d{13}$/.test(code) || span >= 190
    // Fast zero-dependency 1D EAN/UPC scan before falling back to ZXing for QR / Code128.
    for (const item of decodeEanFromCanvas(canvas, { requireConsensus: live })) {
      const b = item.boundingBox
      values.push(item.rawValue)
      if (b) {
        record(item.rawValue, b.x, b.x + b.width, b.y - 10, b.y + 10, item.slope)
      }
    }
    if (values.some(productCode)) return withBarcodeLocation(values, locations)

    if (!readers && !zxingUnavailable) {
      try {
        const { BrowserMultiFormatOneDReader, BrowserQRCodeReader } = await import("@zxing/browser")
        readers = { linear: new BrowserMultiFormatOneDReader(), qr: new BrowserQRCodeReader() }
      } catch (error) {
        zxingUnavailable = true
        logDiagnostic("shelf-reader", "warn", "zxing_unavailable", { error })
      }
    }
    if (!readers) return withBarcodeLocation(values, locations)

    // Preserve the original barcode scale. A thin full-width pass
    // samples more closely spaced rows through a reflective plastic rail.
    if (canvas.height > 640 && typeof document !== "undefined") {
      center ??= document.createElement("canvas")
      for (const [w, h] of live ? [[.72, .42], [1, .09]] : [[1, .25]]) {
        const width = Math.round(canvas.width * w)
        const height = Math.round(canvas.height * h)
        if (center.width !== width) center.width = width
        if (center.height !== height) center.height = height
        const x = Math.round((canvas.width - width) / 2)
        const y = Math.round((canvas.height - height) / 2)
        center.getContext("2d", { willReadFrequently: true }).drawImage(canvas, -x, -y)
        const readBand = () => decodeCanvas(readers.linear, center, (value, x0, x1, y0, y1) =>
          record(value, x0 + x, x1 + x, y0 + y, y1 + y))
        let code = readBand()
        if (!code && live && w === 1) {
          sharpenBars(center)
          code = readBand()
          if (!validGtin(code)) continue
        }
        const anchor = locations.get(productCode(code))
        if (anchor && readableEan(code, anchor.width * canvas.width)) return withBarcodeLocation([code], locations)
      }
    }
    const linear = decodeCanvas(readers.linear, canvas, record)
    values.push(decodeCanvas(readers.qr, canvas))
    if (readableEan(linear, locations.get(linear)?.width * canvas.width)) values.push(linear)
    if (!values.some(productCode)) {
      const rotated = rotateScanImage(canvas)
      try {
        const rotatedCode = decodeCanvas(readers.linear, rotated)
        if (!live || !/^\d{13}$/.test(rotatedCode) ||
          findPhotoBarcodes(rotated).some(box => readableEan(rotatedCode, box.right - box.left))) values.push(rotatedCode)
      }
      finally { rotated.width = rotated.height = 0 }
    }
    // Electronic labels often put the JAN at the edge, below the price.
    if (!values.some(productCode) && typeof document !== "undefined") {
      const band = document.createElement("canvas")
      band.width = canvas.width
      band.height = Math.max(1, Math.ceil(canvas.height / 3))
      const ctx = band.getContext("2d")
      for (const y of [canvas.height - band.height, 0]) {
        ctx.drawImage(canvas, 0, y, band.width, band.height, 0, 0, band.width, band.height)
        const bandCode = decodeCanvas(readers.linear, band, (code, x0, x1, y0, y1) => record(code, x0, x1, y + y0, y + y1))
        if (readableEan(bandCode, locations.get(bandCode)?.width * canvas.width)) values.push(bandCode)
      }
      band.width = band.height = 0
    }
    return withBarcodeLocation(values, locations)
  }
}

export function parseShelfList(text, { keepInvalid = false } = {}) {
  return String(text ?? "").normalize("NFKC").split(/\r?\n/).flatMap((line, index) => {
    if (!line.trim()) return []
    const normalized = line.trim().replace(/^"(\d+)"(?=\s*[,\t])/, "$1")
      .replace(/([,\t]\s*)"([¥￥]?[\d,]+)"$/, "$1$2")
    if (index === 0 && /^(?:"?(?:barcode|jan|gtin|条码|商品条码)"?)[,\t]\s*"?(?:price(?:_yen)?|税込価格|含税价(?:格)?|价格)"?$/i.test(normalized)) return []
    const match = normalized.match(/^(\d+)(?:\s*[,，]\s*|\s+)[¥￥]?(\d{1,3}(?:,\d{3})+|\d+)$/)
    if (!match || !catalogGtin(match[1]) || !validShelfPrice(match[2].replaceAll(",", ""))) {
      const error = `第 ${index + 1} 行格式有误，请填写「条码 价格」。`
      if (!keepInvalid) throw new Error(error)
      const fields = normalized.match(/^(\d+)[,\s]+(.*)$/)
      // Preserve the original line for review. Never guess a price from malformed columns.
      return [{ code: fields?.[1] || "", price: "", error: error + " 原文：" + line.trim() }]
    }
    return [{ code: match[1], price: String(Number(match[2].replaceAll(",", ""))) }]
  })
}

export const validShelfPrice = (value) => /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= MAX_SHELF_PRICE_YEN

export function makeShelfPriceImage(original, barcode) {
  if (!original?.width || !original?.height) throw new RangeError("makeShelfPriceImage requires a non-empty image")
  const canvas = document.createElement("canvas")
  const scale = Math.min(1, 1200 / Math.max(original.width, original.height))
  canvas.width = Math.max(1, Math.round(original.width * scale))
  canvas.height = Math.max(1, Math.round(original.height * scale))
  const context = canvas.getContext("2d", { alpha: false })
  // Preserve red and black ink until the printed price rows have been located.
  if (barcode?.slope && barcode.guide) {
    // Rotate around the JAN so its normalized anchor stays valid. Use
    // only pixels inside the guide to avoid pulling in adjacent offers.
    const guide = barcode.guide
    const cx = (barcode.x + barcode.width / 2) * canvas.width
    const cy = barcode.y * canvas.height
    context.fillStyle = "white"
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.translate(cx, cy)
    context.rotate(-Math.atan(barcode.slope))
    context.drawImage(original, guide.x * original.width, guide.y * original.height,
      guide.width * original.width, guide.height * original.height,
      guide.x * canvas.width - cx, guide.y * canvas.height - cy,
      guide.width * canvas.width, guide.height * canvas.height)
    context.resetTransform()
  } else context.drawImage(original, 0, 0, canvas.width, canvas.height)
  return canvas
}

export function recentShelfStore(userId, storeId) {
  const key = `aprice:admin-shelf-store:${userId}`
  try {
    if (storeId) localStorage.setItem(key, storeId)
    return localStorage.getItem(key) || ""
  } catch {
    return ""
  }
}

// Derived from the current queue. Never store this separately from its inputs.
export function shelfBatchState(rows, busy, streaming) {
  if (busy === "save") return { phase: "saving", hint: "" }
  if (streaming) return { phase: "scanning", hint: "扫完后点「停止扫描」，再核对并保存。" }
  if (busy) return { phase: "processing", hint: "正在处理价签，完成后即可核对。" }
  if (!rows.length) return { phase: "empty", hint: "" }

  const seen = new Set()
  for (const [index, row] of rows.entries()) {
    const line = index + 1
    const code = productCode(row.code)
    if (!code) return { phase: "invalid-code", line, hint: `请补扫或修正第 ${line} 行的商品条码。` }
    if (!validShelfPrice(row.price)) return { phase: "invalid-price", line, hint: `请在第 ${line} 行填写 1–100,000 的整数含税价格。` }
    const key = shelfQuoteKey(row)
    if (seen.has(key)) return { phase: "duplicate", line, hint: `第 ${line} 行与前面的条目重复，请核对门店、采集日期、条码和会员价类型。` }
    seen.add(key)
  }
  return { phase: "ready", hint: "" }
}
