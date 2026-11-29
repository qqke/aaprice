import { createBarcodeScanner, rotateScanImage } from "./barcode-scanner.mjs"
import { catalogGtin } from "./gtin.mjs"
import { parseShelfPrice } from "./scan-price.mjs"

export function productCode(value) {
  const input = String(value || "").normalize("NFKC").trim()
  if (catalogGtin(input)) return input
  try {
    const url = new URL(input)
    if (!["https:", "http:"].includes(url.protocol)) return ""
    const code = url.searchParams.get("jan") || url.searchParams.get("gtin") || url.searchParams.get("barcode")
      || url.pathname.match(/\/(?:01\/)?(\d{8}|\d{12,14})\/?$/)?.[1]
    return code && catalogGtin(code) ? code : ""
  } catch {
    return ""
  }
}

export function shelfPriceChoices(text) {
  const normalized = String(text || "").normalize("NFKC")
  const numbers = [...normalized.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d{1,6})(?![\d.,])/g)]
    .map((match) => Number(match[1].replaceAll(",", "")))
    .filter((price) => price > 0 && price <= 100000)
  const choices = [...new Set(numbers)]
  const pairs = choices.filter((gross) => choices.some((net) => net >= 10 && net < gross
    && [1.08, 1.1].some((rate) => Math.abs(net * rate - gross) < 1)))
  const marked = parseShelfPrice(normalized)
  const price = marked.price || (pairs.length === 1 ? String(pairs[0]) : "")
  return { price, choices: [...new Set([Number(price), ...choices])].filter(Boolean).slice(0, 8) }
}

export async function scanShelfCode(canvas) {
  const [linear, { BrowserQRCodeReader }] = await Promise.all([createBarcodeScanner(), import("@zxing/browser")])
  const qr = new BrowserQRCodeReader()
  const codes = (await linear.detect(canvas)).map(({ rawValue }) => productCode(rawValue))
  if (!codes.some(Boolean)) {
    const rotated = rotateScanImage(canvas)
    try {
      codes.push(...(await linear.detect(rotated)).map(({ rawValue }) => productCode(rawValue)))
    } finally {
      rotated.width = rotated.height = 0
    }
  }
  try {
    codes.push(productCode(qr.decodeFromCanvas(canvas).getText()))
  } catch (error) {
    if (!["NotFoundException", "ChecksumException", "FormatException"].includes(error.getKind?.())) throw error
  }
  const matches = new Map(codes.filter(Boolean).map((code) => [catalogGtin(code), code]))
  return matches.size === 1 ? [...matches.values()][0] : ""
}

export function makeShelfPriceImage(original) {
  const canvas = document.createElement("canvas")
  const scale = Math.min(1, 1200 / Math.max(original.width, original.height))
  canvas.width = Math.max(1, Math.round(original.width * scale))
  canvas.height = Math.max(1, Math.round(original.height * scale))
  const context = canvas.getContext("2d", { alpha: false })
  context.filter = "grayscale(1) contrast(1.45)"
  context.drawImage(original, 0, 0, canvas.width, canvas.height)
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
