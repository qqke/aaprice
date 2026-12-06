import { isTaxPair, parseYenToken } from "./tax-price.mjs"

export function parseShelfPrice(text, confidence = 0) {
  const normalized = String(text || "").normalize("NFKC")
  const amounts = [...normalized.matchAll(/(?:[¥￥]\s*(\d{1,3}(?:,\d{3})+|\d{1,6})(?![\d.,])|(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d{1,6})\s*円)/g)]
    .map((match) => ({ price: parseYenToken(match[1] || match[2]), index: match.index, end: match.index + match[0].length }))
    .filter(({ price }) => price > 0)
  const taxed = amounts.filter(({ index, end }) =>
    /税\s*込(?:み|価格)?[ \t:()]*$/.test(normalized.slice(Math.max(0, index - 12), index))
    || /^[ \t]*(?:円[ \t]*)?\([ \t]*税込(?:み)?[ \t]*\)/.test(normalized.slice(end)))
  const choices = [...new Set((taxed.length ? taxed : amounts).map(({ price }) => price))]
  if (choices.length !== 1) {
    // Only two clean numeric lines qualify for automatic tax-pair recognition.
    const numbers = [...new Set([...normalized.matchAll(/(?<![\d.,])(\d{1,3}(?:[,.]\d{3})+|\d{2,6})(?![\d.,])/g)]
      .map((match) => parseYenToken(match[1]))
      .filter((value) => value >= 50))].sort((a, b) => a - b)
    const pair = numbers.length === 2 && isTaxPair(numbers[0], numbers[1])
    const lines = normalized.trim().split(/\r?\n/).map(line => line.trim())
    const cleanPair = lines.length === 2 && lines.every(line => /^(?:\d{2,6}|\d{1,3}(?:,\d{3})+)$/.test(line))
    return { price: pair ? String(numbers[1]) : "", automatic: Boolean(pair && cleanPair && confidence >= 92) }
  }
  return { price: String(choices[0]), automatic: taxed.length > 0 && confidence >= 80 }
}
