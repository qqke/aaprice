// Shared Japanese retail price normalization and 8%/10% tax-pair matching.
export const MAX_SHELF_PRICE_YEN = 100_000

export function parseYenToken(token) {
  const cleaned = String(token || "").replaceAll(",", "").replaceAll(".", "")
  if (!/^\d+$/.test(cleaned)) return 0
  const value = Number(cleaned)
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_SHELF_PRICE_YEN ? value : 0
}

// OCR can put spaces on either side of a printed thousands separator.
// Accept one isolated amount, never join lines, quantities or decimal cents.
export function parseAmountLine(text) {
  const token = String(text ?? "").normalize("NFKC").trim()
    .replace(/[.,]$/, "").trimEnd()
    .replace(/^(\d{1,3})(?: *[,.] *| +)(\d{3})$/, "$1$2")
  return /^\d{2,6}$/.test(token) ? parseYenToken(token) : 0
}

export function isTaxPair(net, gross) {
  return net >= 10 && net < gross && (Math.abs(gross * 100 - net * 108) < 100 || Math.abs(gross * 100 - net * 110) < 100)
}

export function findMatchingGrossAmounts(nets, grosses) {
  if (nets.length <= 2) return grosses.filter(gross => nets.some(net => isTaxPair(net, gross)))
  const possible = new Set()
  for (const net of nets) {
    if (net < 10) continue
    for (const rate of [108, 110]) {
      const scaled = net * rate
      const lower = Math.floor(scaled / 100)
      if (lower > net) possible.add(lower)
      possible.add(Math.ceil(scaled / 100))
    }
  }
  return grosses.filter(gross => possible.has(gross))
}
