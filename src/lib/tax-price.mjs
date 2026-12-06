// Shared Japanese retail price normalization and 8%/10% tax-pair matching.
export const MAX_SHELF_PRICE_YEN = 100_000

export function parseYenToken(token) {
  const cleaned = String(token || "").replaceAll(",", "").replaceAll(".", "")
  if (!/^\d+$/.test(cleaned)) return 0
  const value = Number(cleaned)
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_SHELF_PRICE_YEN ? value : 0
}

export function isTaxPair(net, gross) {
  return net >= 10 && net < gross && (Math.abs(gross - net * 1.08) < 1 || Math.abs(gross - net * 1.1) < 1)
}

export function findMatchingGrossAmounts(nets, grosses) {
  const matches = []
  for (const gross of grosses) {
    if (nets.some((net) => isTaxPair(net, gross))) matches.push(gross)
  }
  return matches
}
